import { publicConfig } from './publicConfig';
export type AiModelProfile = 'default' | 'gpt-5.5';

export const deployedAiModelProfile: AiModelProfile =
  publicConfig.profile === 'gpt-5.5'
    ? 'gpt-5.5'
    : 'default';
