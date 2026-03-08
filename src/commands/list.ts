import { ListTasksCommand, DescribeTasksCommand } from '@aws-sdk/client-ecs';
import type { BastionConfig } from '../types';
import { loadConfig } from '../lib/config';
import { ecsClient } from '../lib/aws-client';

interface ListOptions {
  profile?: string;
  region?: string;
  cluster?: string;
}

function formatDate(d: Date): string {
  return d.toLocaleString('ja-JP', { hour12: false });
}

export async function runList(opts: ListOptions): Promise<void> {
  const config: BastionConfig = loadConfig();
  const profile = opts.profile ?? config.profile ?? 'default';
  const region = opts.region ?? config.region ?? 'ap-northeast-1';
  const clusterName = opts.cluster ?? config.cluster_name;

  if (!clusterName) {
    throw new Error('cluster_name is required. Run `bastionctl bootstrap` or set --cluster.');
  }

  const ecs = ecsClient({ profile, region });

  // List all running/pending tasks in the cluster
  const listResult = await ecs.send(
    new ListTasksCommand({ cluster: clusterName, desiredStatus: 'RUNNING' }),
  );
  const taskArns = listResult.taskArns ?? [];

  if (taskArns.length === 0) {
    console.log('No running tasks found.');
    return;
  }

  // Describe tasks with tags
  const descResult = await ecs.send(
    new DescribeTasksCommand({ cluster: clusterName, tasks: taskArns, include: ['TAGS'] }),
  );

  const bastionTasks = (descResult.tasks ?? []).filter((t) =>
    (t.tags ?? []).some((tag) => tag.key === 'bastionctl' && tag.value === 'true'),
  );

  if (bastionTasks.length === 0) {
    console.log('No bastionctl tasks found.');
    return;
  }

  console.log(`bastionctl tasks in cluster: ${clusterName}\n`);
  console.log(
    'TASK ID                          STATUS    STARTED AT            PROFILE',
  );
  console.log('-'.repeat(80));

  for (const task of bastionTasks) {
    const taskId = (task.taskArn ?? '').split('/').pop() ?? '';
    const status = task.lastStatus ?? '-';
    const startedAt = task.startedAt ? formatDate(task.startedAt) : '-';
    const profileTag =
      (task.tags ?? []).find((t) => t.key === 'bastionctl:profile')?.value ?? '-';

    console.log(
      `${taskId.padEnd(32)} ${status.padEnd(9)} ${startedAt.padEnd(21)} ${profileTag}`,
    );
  }

  console.log(`\nTotal: ${bastionTasks.length} task(s)`);
  console.log('\nTo stop all tasks: bastionctl cleanup');
}
