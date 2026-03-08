import { DescribeTasksCommand } from '@aws-sdk/client-ecs';
import type { BastionConfig } from '../types';
import { loadConfig } from '../lib/config';
import { ecsClient } from '../lib/aws-client';
import { openExecSession } from '../lib/exec-session';

interface ReconnectOptions {
  taskId: string;
  profile?: string;
  region?: string;
  cluster?: string;
  command?: string;
}

export async function runReconnect(opts: ReconnectOptions): Promise<void> {
  const config: BastionConfig = loadConfig();
  const profile = opts.profile ?? config.profile ?? 'default';
  const region = opts.region ?? config.region ?? 'ap-northeast-1';
  const clusterName = opts.cluster ?? config.cluster_name;
  const containerName = config.container_name ?? 'bastion';
  const s3Bucket = config.s3_bucket ?? '';
  const command = opts.command ?? '/bin/bash';

  if (!clusterName) {
    throw new Error('cluster_name is required. Run `bastionctl bootstrap` or set --cluster.');
  }

  const ecs = ecsClient({ profile, region });

  // タスクIDからARNを解決し、タスクの状態を確認
  const descResult = await ecs.send(
    new DescribeTasksCommand({ cluster: clusterName, tasks: [opts.taskId], include: ['TAGS'] }),
  );
  const task = descResult.tasks?.[0];

  if (!task || !task.taskArn) {
    throw new Error(`Task not found: ${opts.taskId}`);
  }
  if (task.lastStatus !== 'RUNNING') {
    throw new Error(`Task is not running (status: ${task.lastStatus}). Use \`bastionctl list\` to check available tasks.`);
  }

  const isBastionTask = (task.tags ?? []).some(
    (t) => t.key === 'bastionctl' && t.value === 'true',
  );
  if (!isBastionTask) {
    throw new Error(`Task ${opts.taskId} was not started by bastionctl.`);
  }

  const taskId = task.taskArn.split('/').pop() ?? opts.taskId;
  console.log(`Reconnecting to task: ${taskId}`);
  console.log(`  Cluster:  ${clusterName}`);
  console.log(`  Command:  ${command}`);
  console.log('');

  // タスクはユーザーが管理するので、reconnect 後は停止しない
  await openExecSession(ecs, {
    profile,
    region,
    clusterName,
    taskArn: task.taskArn,
    containerName,
    command,
    s3Bucket,
  });
}
