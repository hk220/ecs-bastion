#!/usr/bin/env node
import { Command } from 'commander';
import { runBootstrap } from '../src/commands/bootstrap';
import { runConnect } from '../src/commands/connect';
import { runList } from '../src/commands/list';
import { runCleanup } from '../src/commands/cleanup';
import { runReconnect } from '../src/commands/reconnect';
import { runDestroy } from '../src/commands/destroy';

const program = new Command();

program
  .name('bastionctl')
  .description('Temporary ECS bastion container for VPC debugging via ECS Exec')
  .version('0.1.0');

program
  .command('bootstrap')
  .description('Create or update the bastionctl CloudFormation stack (ECS Cluster, Task Definition, S3 logs bucket)')
  .option('--profile <name>', 'AWS profile name')
  .option('--region <region>', 'AWS region')
  .option('--stack-name <name>', 'CloudFormation stack name', 'bastionctl')
  .option('--vpc-id <id>', 'VPC ID (required to auto-create a security group)')
  .action(async (opts) => {
    try {
      await runBootstrap({
        profile: opts.profile,
        region: opts.region,
        stackName: opts.stackName,
        vpcId: opts.vpcId,
      });
    } catch (err) {
      console.error('Bootstrap failed:', (err as Error).message);
      process.exit(1);
    }
  });

program
  .command('connect')
  .description('Start a temporary ECS Fargate task and open an interactive terminal via ECS Exec')
  .option('--profile <name>', 'AWS profile name')
  .option('--region <region>', 'AWS region')
  .option('--subnet-id <id>', 'Subnet ID for the Fargate task')
  .option('--sg-id <id>', 'Security group ID for the Fargate task')
  .option('--cluster <name>', 'ECS cluster name')
  .option('--task-def <name>', 'ECS task definition family name or ARN')
  .option('--image <uri>', 'Container image URI (default: ubuntu:22.04)')
  .option('--command <cmd>', 'Shell command to run in the container (default: /bin/bash)')
  .action(async (opts) => {
    try {
      await runConnect({
        profile: opts.profile,
        region: opts.region,
        subnetId: opts.subnetId,
        sgId: opts.sgId,
        cluster: opts.cluster,
        taskDef: opts.taskDef,
        image: opts.image,
        command: opts.command,
      });
    } catch (err) {
      console.error('Connect failed:', (err as Error).message);
      process.exit(1);
    }
  });

program
  .command('list')
  .description('List running bastionctl ECS tasks')
  .option('--profile <name>', 'AWS profile name')
  .option('--region <region>', 'AWS region')
  .option('--cluster <name>', 'ECS cluster name')
  .action(async (opts) => {
    try {
      await runList({
        profile: opts.profile,
        region: opts.region,
        cluster: opts.cluster,
      });
    } catch (err) {
      console.error('List failed:', (err as Error).message);
      process.exit(1);
    }
  });

program
  .command('cleanup')
  .description('Stop all running bastionctl ECS tasks')
  .option('--profile <name>', 'AWS profile name')
  .option('--region <region>', 'AWS region')
  .option('--cluster <name>', 'ECS cluster name')
  .option('-y, --yes', 'Skip confirmation prompt')
  .action(async (opts) => {
    try {
      await runCleanup({
        profile: opts.profile,
        region: opts.region,
        cluster: opts.cluster,
        yes: opts.yes,
      });
    } catch (err) {
      console.error('Cleanup failed:', (err as Error).message);
      process.exit(1);
    }
  });

program
  .command('reconnect <task-id>')
  .description('Reconnect to an existing running bastionctl ECS task')
  .option('--profile <name>', 'AWS profile name')
  .option('--region <region>', 'AWS region')
  .option('--cluster <name>', 'ECS cluster name')
  .option('--command <cmd>', 'Shell command to run in the container (default: /bin/bash)')
  .action(async (taskId, opts) => {
    try {
      await runReconnect({
        taskId,
        profile: opts.profile,
        region: opts.region,
        cluster: opts.cluster,
        command: opts.command,
      });
    } catch (err) {
      console.error('Reconnect failed:', (err as Error).message);
      process.exit(1);
    }
  });

program
  .command('destroy')
  .description('Delete the bastionctl CloudFormation stack (S3 bucket is retained for audit)')
  .option('--profile <name>', 'AWS profile name')
  .option('--region <region>', 'AWS region')
  .option('--stack-name <name>', 'CloudFormation stack name', 'bastionctl')
  .option('-y, --yes', 'Skip confirmation prompt')
  .action(async (opts) => {
    try {
      await runDestroy({
        profile: opts.profile,
        region: opts.region,
        stackName: opts.stackName,
        yes: opts.yes,
      });
    } catch (err) {
      console.error('Destroy failed:', (err as Error).message);
      process.exit(1);
    }
  });

program.parseAsync(process.argv);
