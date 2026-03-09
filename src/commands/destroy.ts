import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import {
  DescribeStacksCommand,
  UpdateStackCommand,
  DeleteStackCommand,
  waitUntilStackUpdateComplete,
  waitUntilStackDeleteComplete,
  type Capability,
} from '@aws-sdk/client-cloudformation';
import type { BastionConfig } from '../types';
import { loadConfig, saveConfig } from '../lib/config';
import { cfnClient } from '../lib/aws-client';

const TEMPLATES_DIR = path.join(__dirname, '../../templates');

interface DestroyOptions {
  profile?: string;
  region?: string;
  stackName?: string;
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

export async function runDestroy(opts: DestroyOptions): Promise<void> {
  const config: BastionConfig = loadConfig();
  const profile = opts.profile ?? config.profile ?? 'default';
  const region = opts.region ?? config.region ?? 'ap-northeast-1';
  const stackName = opts.stackName ?? config.stack_name ?? 'bastionctl';

  const cfn = cfnClient({ profile, region });
  const capabilities: Capability[] = ['CAPABILITY_NAMED_IAM'];
  const templateBody = fs.readFileSync(path.join(TEMPLATES_DIR, 'stack.yaml'), 'utf-8');

  // スタックの存在確認
  let s3Bucket: string | undefined;
  try {
    const desc = await cfn.send(new DescribeStacksCommand({ StackName: stackName }));
    const outputs = desc.Stacks?.[0]?.Outputs ?? [];
    s3Bucket = outputs.find((o) => o.OutputKey === 'S3Bucket')?.OutputValue ?? config.s3_bucket;
  } catch (err) {
    if (err instanceof Error && err.message.includes('does not exist')) {
      throw new Error(`Stack "${stackName}" does not exist.`);
    }
    throw err;
  }

  console.log('The following AWS resources will be permanently deleted:\n');
  console.log(`  CloudFormation Stack: ${stackName}`);
  console.log(`  Region:               ${region}`);
  console.log(`  Profile:              ${profile}`);
  console.log('  (ECS Cluster, Task Definition, IAM Roles, CloudWatch Logs, Security Group)\n');
  if (s3Bucket) {
    console.log(`  [RETAINED] S3 Bucket (証跡保存): ${s3Bucket}`);
    console.log('             手動削除: aws s3 rb s3://<bucket> --force\n');
  }

  if (!opts.yes) {
    const ok = await confirm('Are you sure you want to destroy all resources? [y/N] ');
    if (!ok) {
      console.log('Cancelled.');
      return;
    }
  }

  // スタック更新で DeletionPolicy: Retain を先に適用する
  // （旧スタックが Retain なしで作られていた場合でも S3 を確実に保護する）
  console.log('\nApplying DeletionPolicy: Retain to S3 bucket...');
  try {
    await cfn.send(
      new UpdateStackCommand({
        StackName: stackName,
        TemplateBody: templateBody,
        Capabilities: capabilities,
      }),
    );
    await waitUntilStackUpdateComplete({ client: cfn, maxWaitTime: 300 }, { StackName: stackName });
    console.log('DeletionPolicy applied.');
  } catch (err) {
    if (err instanceof Error && err.message.includes('No updates are to be performed')) {
      console.log('DeletionPolicy already applied, skipping update.');
    } else {
      throw err;
    }
  }

  // CloudFormation スタックを削除（S3バケットは DeletionPolicy: Retain のため残る）
  console.log(`\nDeleting CloudFormation stack: ${stackName}...`);
  await cfn.send(new DeleteStackCommand({ StackName: stackName }));
  await waitUntilStackDeleteComplete({ client: cfn, maxWaitTime: 600 }, { StackName: stackName });
  console.log('Stack deleted.');

  // config.yaml からスタック関連フィールドを削除
  saveConfig({
    profile,
    region,
    stack_name: undefined,
    cluster_name: undefined,
    task_definition: undefined,
    s3_bucket: undefined,
    container_name: undefined,
    security_group_id: undefined,
  });

  console.log('\nDestroy complete.');
  if (s3Bucket) {
    console.log(`Session logs are preserved at: s3://${s3Bucket}/sessions/`);
  }
  console.log('~/.bastionctl/config.yaml updated.');
}
