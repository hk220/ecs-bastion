import { spawn } from 'child_process';
import {
  RunTaskCommand,
  StopTaskCommand,
  DescribeTasksCommand,
  DescribeTaskDefinitionCommand,
  RegisterTaskDefinitionCommand,
  DeregisterTaskDefinitionCommand,
  ExecuteCommandCommand,
  waitUntilTasksRunning,
} from '@aws-sdk/client-ecs';
import type { ConnectOptions, ResolvedConnectConfig } from '../types';
import { loadConfig } from '../lib/config';
import { ecsClient } from '../lib/aws-client';

function resolveConfig(opts: ConnectOptions): ResolvedConnectConfig {
  const config = loadConfig();

  const profile = opts.profile ?? config.profile ?? 'default';
  const region = opts.region ?? config.region ?? 'ap-northeast-1';
  const clusterName = opts.cluster ?? config.cluster_name;
  const taskDefinition = opts.taskDef ?? config.task_definition;
  const s3Bucket = config.s3_bucket ?? '';
  const containerName = config.container_name ?? 'bastion';
  const subnetId = opts.subnetId ?? config.subnet_id;
  const securityGroupId = opts.sgId ?? config.security_group_id;
  const image = opts.image ?? 'ubuntu:22.04';
  const command = opts.command ?? '/bin/bash';

  if (!clusterName) throw new Error('cluster_name is required. Run `bastionctl bootstrap` or set --cluster.');
  if (!taskDefinition) throw new Error('task_definition is required. Run `bastionctl bootstrap` or set --task-def.');
  if (!subnetId) throw new Error('subnet_id is required. Set --subnet-id or configure it in ~/.bastionctl/config.yaml.');
  if (!securityGroupId) throw new Error('security_group_id is required. Set --sg-id or configure it in ~/.bastionctl/config.yaml.');

  return { profile, region, clusterName, taskDefinition, s3Bucket, containerName, subnetId, securityGroupId, image, command };
}

function extractTaskId(taskArn: string): string {
  return taskArn.split('/').pop() ?? taskArn;
}

/**
 * If the user requested a custom image, register a new task definition revision
 * with the overridden image and return its ARN. Otherwise return undefined.
 */
async function registerImageOverride(
  ecs: ReturnType<typeof ecsClient>,
  baseTaskDef: string,
  containerName: string,
  image: string,
): Promise<string | undefined> {
  const desc = await ecs.send(new DescribeTaskDefinitionCommand({ taskDefinition: baseTaskDef }));
  const td = desc.taskDefinition;
  if (!td) throw new Error(`Task definition ${baseTaskDef} not found.`);

  const containers = (td.containerDefinitions ?? []).map((c) =>
    c.name === containerName ? { ...c, image } : c,
  );

  const reg = await ecs.send(
    new RegisterTaskDefinitionCommand({
      family: `${td.family}-custom`,
      networkMode: td.networkMode,
      requiresCompatibilities: td.requiresCompatibilities,
      cpu: td.cpu,
      memory: td.memory,
      executionRoleArn: td.executionRoleArn,
      taskRoleArn: td.taskRoleArn,
      containerDefinitions: containers,
      volumes: td.volumes,
    }),
  );
  return reg.taskDefinition?.taskDefinitionArn;
}

export async function runConnect(opts: ConnectOptions): Promise<void> {
  const cfg = resolveConfig(opts);
  const ecs = ecsClient({ profile: cfg.profile, region: cfg.region });

  console.log(`Starting bastion task in cluster: ${cfg.clusterName}`);
  console.log(`  Subnet:   ${cfg.subnetId}`);
  console.log(`  SG:       ${cfg.securityGroupId}`);
  console.log(`  Image:    ${cfg.image}`);
  console.log(`  Command:  ${cfg.command}`);
  console.log('');

  // If a custom image is requested, register a temporary task definition revision
  let taskDefToUse = cfg.taskDefinition;
  let tempTaskDefArn: string | undefined;
  const defaultImage = 'ubuntu:22.04';

  if (cfg.image !== defaultImage) {
    console.log(`Registering temporary task definition with image: ${cfg.image}`);
    tempTaskDefArn = await registerImageOverride(ecs, cfg.taskDefinition, cfg.containerName, cfg.image);
    if (!tempTaskDefArn) throw new Error('Failed to register temporary task definition.');
    taskDefToUse = tempTaskDefArn;
  }

  // Run task
  const runResult = await ecs.send(
    new RunTaskCommand({
      cluster: cfg.clusterName,
      taskDefinition: taskDefToUse,
      launchType: 'FARGATE',
      platformVersion: 'LATEST',
      enableExecuteCommand: true,
      networkConfiguration: {
        awsvpcConfiguration: {
          subnets: [cfg.subnetId],
          securityGroups: [cfg.securityGroupId],
          assignPublicIp: 'ENABLED',
        },
      },
      tags: [
        { key: 'bastionctl', value: 'true' },
        { key: 'bastionctl:profile', value: cfg.profile },
      ],
    }),
  );

  const taskArn = runResult.tasks?.[0]?.taskArn;
  if (!taskArn) {
    throw new Error(`Failed to start task. Failures: ${JSON.stringify(runResult.failures)}`);
  }
  const taskId = extractTaskId(taskArn);
  console.log(`Task started: ${taskId}`);
  console.log('Waiting for task to reach RUNNING state...');

  // Wait for running
  await waitUntilTasksRunning(
    { client: ecs, maxWaitTime: 300 },
    { cluster: cfg.clusterName, tasks: [taskArn] },
  );
  console.log('Task is RUNNING.');

  // Get container runtime ID
  const descResult = await ecs.send(
    new DescribeTasksCommand({ cluster: cfg.clusterName, tasks: [taskArn] }),
  );
  const container = descResult.tasks?.[0]?.containers?.find((c) => c.name === cfg.containerName);
  const runtimeId = container?.runtimeId;
  if (!runtimeId) {
    throw new Error('Could not retrieve container runtimeId.');
  }

  // ExecuteCommand
  console.log('Opening ECS Exec session...\n');
  const execResult = await ecs.send(
    new ExecuteCommandCommand({
      cluster: cfg.clusterName,
      task: taskArn,
      container: cfg.containerName,
      command: cfg.command,
      interactive: true,
    }),
  );

  const session = execResult.session;
  if (!session?.sessionId || !session.streamUrl || !session.tokenValue) {
    throw new Error('Failed to create ECS Exec session.');
  }

  // Build session-manager-plugin arguments
  const sessionJson = JSON.stringify({
    SessionId: session.sessionId,
    TokenValue: session.tokenValue,
    StreamUrl: session.streamUrl,
  });
  const paramsJson = JSON.stringify({
    Target: `ecs:${cfg.clusterName}_${taskId}_${runtimeId}`,
  });
  const ssmEndpoint = `https://ssm.${cfg.region}.amazonaws.com`;

  // Cleanup helper
  const cleanup = async () => {
    try {
      await ecs.send(new StopTaskCommand({ cluster: cfg.clusterName, task: taskArn, reason: 'bastionctl session ended' }));
    } catch {
      // Best effort
    }
    if (tempTaskDefArn) {
      try {
        await ecs.send(new DeregisterTaskDefinitionCommand({ taskDefinition: tempTaskDefArn }));
      } catch {
        // Best effort
      }
    }
  };

  // Spawn session-manager-plugin
  const plugin = spawn(
    'session-manager-plugin',
    [sessionJson, cfg.region, 'StartSession', cfg.profile, paramsJson, ssmEndpoint],
    { stdio: 'inherit' },
  );

  await new Promise<void>((resolve, reject) => {
    plugin.on('close', async (code) => {
      console.log(`\nSession ended (exit code: ${code}).`);
      console.log('Stopping ECS task...');
      await cleanup();
      console.log(`Task ${taskId} stopped.`);
      if (cfg.s3Bucket) {
        console.log(`\nSession logs: s3://${cfg.s3Bucket}/sessions/${session.sessionId}.log`);
      }
      resolve();
    });
    plugin.on('error', async (err) => {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        console.error('\nError: session-manager-plugin not found.');
        console.error('Install it from: https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html');
      } else {
        console.error('\nPlugin error:', err.message);
      }
      await cleanup();
      reject(err);
    });

    const onSignal = async () => {
      plugin.kill('SIGTERM');
    };
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
  });
}
