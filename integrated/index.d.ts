import type {Context} from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-llm/types';
declare module '@deepseek-ai/dsh-llm/types' { interface LlmRequestPurposeMap { 'suishouji-suggestion':true } }
export const name:'suishouji-integrated';
export const inject:string[];
export function apply(ctx:Context):void;
