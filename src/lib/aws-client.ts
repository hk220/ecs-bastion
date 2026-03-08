import { CloudFormationClient } from '@aws-sdk/client-cloudformation';
import { ECSClient } from '@aws-sdk/client-ecs';
import { SSMClient } from '@aws-sdk/client-ssm';
import { fromIni } from '@aws-sdk/credential-providers';

interface ClientOptions {
  profile: string;
  region: string;
}

function credentials(profile: string) {
  return fromIni({ profile });
}

export function cfnClient({ profile, region }: ClientOptions): CloudFormationClient {
  return new CloudFormationClient({ region, credentials: credentials(profile) });
}

export function ecsClient({ profile, region }: ClientOptions): ECSClient {
  return new ECSClient({ region, credentials: credentials(profile) });
}

export function ssmClient({ profile, region }: ClientOptions): SSMClient {
  return new SSMClient({ region, credentials: credentials(profile) });
}
