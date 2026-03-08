import * as fs from 'fs';
import * as path from 'path';
import {
  CreateStackCommand,
  UpdateStackCommand,
  DescribeStacksCommand,
  waitUntilStackCreateComplete,
  waitUntilStackUpdateComplete,
  type Capability,
} from '@aws-sdk/client-cloudformation';
import type { BootstrapOptions } from '../types';
import { loadConfig, saveConfig } from '../lib/config';
import { cfnClient } from '../lib/aws-client';

const TEMPLATES_DIR = path.join(__dirname, '../../templates');

export async function runBootstrap(opts: BootstrapOptions): Promise<void> {
  const config = loadConfig();
  const profile = opts.profile ?? config.profile ?? 'default';
  const region = opts.region ?? config.region ?? 'ap-northeast-1';
  const stackName = opts.stackName ?? config.stack_name ?? 'bastionctl';

  const cfn = cfnClient({ profile, region });
  const templateBody = fs.readFileSync(path.join(TEMPLATES_DIR, 'stack.yaml'), 'utf-8');

  const parameters = opts.vpcId
    ? [{ ParameterKey: 'VpcId', ParameterValue: opts.vpcId }]
    : [{ ParameterKey: 'VpcId', ParameterValue: '' }];

  const capabilities: Capability[] = ['CAPABILITY_NAMED_IAM'];

  console.log(`Deploying CloudFormation stack: ${stackName} (region: ${region}, profile: ${profile})`);

  let isUpdate = false;

  // Check if stack already exists
  try {
    const desc = await cfn.send(new DescribeStacksCommand({ StackName: stackName }));
    const status = desc.Stacks?.[0]?.StackStatus ?? '';
    if (status === 'ROLLBACK_COMPLETE') {
      throw new Error(
        `Stack ${stackName} is in ROLLBACK_COMPLETE state. Delete it manually before bootstrapping again.`,
      );
    }
    isUpdate = true;
  } catch (err: unknown) {
    if (err instanceof Error && err.message.includes('does not exist')) {
      isUpdate = false;
    } else {
      throw err;
    }
  }

  if (isUpdate) {
    console.log('Stack exists — updating...');
    try {
      await cfn.send(
        new UpdateStackCommand({ StackName: stackName, TemplateBody: templateBody, Parameters: parameters, Capabilities: capabilities }),
      );
      await waitUntilStackUpdateComplete({ client: cfn, maxWaitTime: 600 }, { StackName: stackName });
    } catch (err: unknown) {
      if (err instanceof Error && err.message.includes('No updates are to be performed')) {
        console.log('Stack is already up-to-date.');
      } else {
        throw err;
      }
    }
  } else {
    console.log('Creating new stack...');
    await cfn.send(
      new CreateStackCommand({ StackName: stackName, TemplateBody: templateBody, Parameters: parameters, Capabilities: capabilities }),
    );
    await waitUntilStackCreateComplete({ client: cfn, maxWaitTime: 600 }, { StackName: stackName });
  }

  // Fetch outputs and save to config
  const desc = await cfn.send(new DescribeStacksCommand({ StackName: stackName }));
  const outputs = desc.Stacks?.[0]?.Outputs ?? [];
  const get = (key: string) => outputs.find((o) => o.OutputKey === key)?.OutputValue;

  const clusterName = get('ClusterName') ?? 'bastionctl-cluster';
  const taskDefinition = get('TaskDefinition') ?? 'bastionctl-task';
  const s3Bucket = get('S3Bucket') ?? '';
  const securityGroupId = get('SecurityGroupId');

  const updates = {
    profile,
    region,
    stack_name: stackName,
    cluster_name: clusterName,
    task_definition: taskDefinition,
    s3_bucket: s3Bucket,
    container_name: 'bastion',
    ...(securityGroupId ? { security_group_id: securityGroupId } : {}),
  };
  saveConfig(updates);

  console.log('\nBootstrap complete!');
  console.log(`  Cluster:          ${clusterName}`);
  console.log(`  Task Definition:  ${taskDefinition}`);
  console.log(`  S3 Logs Bucket:   ${s3Bucket}`);
  if (securityGroupId) {
    console.log(`  Security Group:   ${securityGroupId}`);
  }
  console.log('\nConfig saved to ~/.bastionctl/config.yaml');
  console.log('\nNext step:');
  console.log('  bastionctl connect --subnet-id <subnet-id> [--sg-id <sg-id>]');
}
