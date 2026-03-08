export interface BastionConfig {
  profile?: string;
  region?: string;
  stack_name?: string;
  cluster_name?: string;
  task_definition?: string;
  s3_bucket?: string;
  container_name?: string;
  subnet_id?: string;
  security_group_id?: string;
}

export interface ConnectOptions {
  profile?: string;
  region?: string;
  subnetId?: string;
  sgId?: string;
  cluster?: string;
  taskDef?: string;
  image?: string;
  command?: string;
}

export interface BootstrapOptions {
  profile?: string;
  region?: string;
  stackName?: string;
  vpcId?: string;
}

export interface ResolvedConnectConfig {
  profile: string;
  region: string;
  clusterName: string;
  taskDefinition: string;
  s3Bucket: string;
  containerName: string;
  subnetId: string;
  securityGroupId: string;
  image: string;
  command: string;
}
