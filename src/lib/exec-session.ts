import { spawn } from 'child_process';
import { DescribeTasksCommand, ExecuteCommandCommand } from '@aws-sdk/client-ecs';
import { ecsClient } from './aws-client';

export interface ExecSessionOptions {
  profile: string;
  region: string;
  clusterName: string;
  taskArn: string;
  containerName: string;
  command: string;
  s3Bucket: string;
  /** セッション終了後に呼ばれるコールバック（タスク停止など） */
  onClose?: () => Promise<void>;
}

function extractTaskId(taskArn: string): string {
  return taskArn.split('/').pop() ?? taskArn;
}

/**
 * 実行中タスクに ECS Exec で接続し、session-manager-plugin を起動する。
 * プラグイン終了後に onClose コールバックを呼ぶ。
 */
export async function openExecSession(
  ecs: ReturnType<typeof ecsClient>,
  opts: ExecSessionOptions,
): Promise<void> {
  const taskId = extractTaskId(opts.taskArn);

  // コンテナの runtimeId を取得
  const descResult = await ecs.send(
    new DescribeTasksCommand({ cluster: opts.clusterName, tasks: [opts.taskArn] }),
  );
  const container = descResult.tasks?.[0]?.containers?.find((c) => c.name === opts.containerName);
  const runtimeId = container?.runtimeId;
  if (!runtimeId) {
    throw new Error('Could not retrieve container runtimeId.');
  }

  // ECS Exec セッションを開始
  console.log('Opening ECS Exec session...\n');
  const execResult = await ecs.send(
    new ExecuteCommandCommand({
      cluster: opts.clusterName,
      task: opts.taskArn,
      container: opts.containerName,
      command: opts.command,
      interactive: true,
    }),
  );

  const session = execResult.session;
  if (!session?.sessionId || !session.streamUrl || !session.tokenValue) {
    throw new Error('Failed to create ECS Exec session.');
  }

  // session-manager-plugin の引数を構築
  const sessionJson = JSON.stringify({
    SessionId: session.sessionId,
    TokenValue: session.tokenValue,
    StreamUrl: session.streamUrl,
  });
  const paramsJson = JSON.stringify({
    Target: `ecs:${opts.clusterName}_${taskId}_${runtimeId}`,
  });
  const ssmEndpoint = `https://ssm.${opts.region}.amazonaws.com`;

  // session-manager-plugin を起動
  const plugin = spawn(
    'session-manager-plugin',
    [sessionJson, opts.region, 'StartSession', opts.profile, paramsJson, ssmEndpoint],
    { stdio: 'inherit' },
  );

  await new Promise<void>((resolve, reject) => {
    plugin.on('close', async (code) => {
      console.log(`\nSession ended (exit code: ${code}).`);
      if (opts.onClose) {
        await opts.onClose();
      }
      if (opts.s3Bucket) {
        console.log(`\nSession logs: s3://${opts.s3Bucket}/sessions/${session.sessionId}.log`);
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
      if (opts.onClose) {
        await opts.onClose();
      }
      reject(err);
    });

    const onSignal = () => { plugin.kill('SIGTERM'); };
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
  });
}
