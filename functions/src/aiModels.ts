import aiModelsConfig from './ai-models.json';

export type GeminiThinkingLevel = 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH';

export interface AiModelsConfig {
  models: {
    flash: string;
    flashLite: string;
    flashLiteStable: string;
    image: string;
  };
  thinkingLevels: {
    flash: GeminiThinkingLevel;
    flashLow: GeminiThinkingLevel;
  };
  aliases: Record<string, keyof AiModelsConfig['models']>;
  fallbacks: Record<string, string[]>;
  providers: {
    aiStudioBaseUrl: string;
  };
}

export const AI_MODELS_CONFIG = aiModelsConfig as AiModelsConfig;
export const AI_MODELS = AI_MODELS_CONFIG.models;
export const AI_THINKING_LEVELS = AI_MODELS_CONFIG.thinkingLevels;
