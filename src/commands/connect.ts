import {
  RunTaskCommand,
  StopTaskCommand,
  DescribeTaskDefinitionCommand,
  RegisterTaskDefinitionCommand,
  DeregisterTaskDefinitionCommand,
  waitUntilTasksRunning,
} from '@aws-sdk/client-ecs';
import type { ConnectOptions, ResolvedConnectConfig } from '../types';
import { loadConfig } from '../lib/config';
import { ecsClient } from '../lib/aws-client';
import { openExecSession } from '../lib/exec-session';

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

  // カスタムイメージ指定時は一時タスク定義を登録
  let taskDefToUse = cfg.taskDefinition;
  let tempTaskDefArn: string | undefined;

  if (cfg.image !== 'ubuntu:22.04') {
    console.log(`Registering temporary task definition with image: ${cfg.image}`);
    tempTaskDefArn = await registerImageOverride(ecs, cfg.taskDefinition, cfg.containerName, cfg.image);
    if (!tempTaskDefArn) throw new Error('Failed to register temporary task definition.');
    taskDefToUse = tempTaskDefArn;
  }

  // タスク起動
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

  await waitUntilTasksRunning(
    { client: ecs, maxWaitTime: 300 },
    { cluster: cfg.clusterName, tasks: [taskArn] },
  );
  console.log('Task is RUNNING.');

  // セッション終了後のクリーンアップ
  const onClose = async () => {
    console.log('Stopping ECS task...');
    try {
      await ecs.send(new StopTaskCommand({ cluster: cfg.clusterName, task: taskArn, reason: 'bastionctl session ended' }));
    } catch { /* best effort */ }
    console.log(`Task ${taskId} stopped.`);

    if (tempTaskDefArn) {
      try {
        await ecs.send(new DeregisterTaskDefinitionCommand({ taskDefinition: tempTaskDefArn }));
      } catch { /* best effort */ }
    }
  };

  await openExecSession(ecs, {
    profile: cfg.profile,
    region: cfg.region,
    clusterName: cfg.clusterName,
    taskArn,
    containerName: cfg.containerName,
    command: cfg.command,
    s3Bucket: cfg.s3Bucket,
    onClose,
  });
}
