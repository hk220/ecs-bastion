import * as readline from 'readline';
import { ListTasksCommand, DescribeTasksCommand, StopTaskCommand } from '@aws-sdk/client-ecs';
import type { BastionConfig } from '../types';
import { loadConfig } from '../lib/config';
import { ecsClient } from '../lib/aws-client';

interface CleanupOptions {
  profile?: string;
  region?: string;
  cluster?: string;
  yes?: boolean;
}

async function confirm(question: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim().toLowerCase() === 'y');
    });
  });
}

export async function runCleanup(opts: CleanupOptions): Promise<void> {
  const config: BastionConfig = loadConfig();
  const profile = opts.profile ?? config.profile ?? 'default';
  const region = opts.region ?? config.region ?? 'ap-northeast-1';
  const clusterName = opts.cluster ?? config.cluster_name;

  if (!clusterName) {
    throw new Error('cluster_name is required. Run `bastionctl bootstrap` or set --cluster.');
  }

  const ecs = ecsClient({ profile, region });

  // List running tasks
  const listResult = await ecs.send(
    new ListTasksCommand({ cluster: clusterName, desiredStatus: 'RUNNING' }),
  );
  const taskArns = listResult.taskArns ?? [];

  if (taskArns.length === 0) {
    console.log('No running tasks found.');
    return;
  }

  // Describe with tags to filter bastionctl tasks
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

  console.log(`Found ${bastionTasks.length} bastionctl task(s) to stop:\n`);
  for (const task of bastionTasks) {
    const taskId = (task.taskArn ?? '').split('/').pop() ?? '';
    const profileTag =
      (task.tags ?? []).find((t) => t.key === 'bastionctl:profile')?.value ?? '-';
    console.log(`  ${taskId}  (profile: ${profileTag})`);
  }
  console.log('');

  // Confirm unless --yes
  if (!opts.yes) {
    const ok = await confirm('Stop all listed tasks? [y/N] ');
    if (!ok) {
      console.log('Cancelled.');
      return;
    }
  }

  // Stop tasks
  let stopped = 0;
  for (const task of bastionTasks) {
    const taskArn = task.taskArn ?? '';
    const taskId = taskArn.split('/').pop() ?? '';
    try {
      await ecs.send(
        new StopTaskCommand({ cluster: clusterName, task: taskArn, reason: 'bastionctl cleanup' }),
      );
      console.log(`Stopped: ${taskId}`);
      stopped++;
    } catch (err) {
      console.error(`Failed to stop ${taskId}: ${(err as Error).message}`);
    }
  }

  console.log(`\nDone. ${stopped}/${bastionTasks.length} task(s) stopped.`);
}
