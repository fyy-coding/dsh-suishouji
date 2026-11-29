import type {Context, Volatile} from '@deepseek-ai/cordis';
import type z from '@deepseek-ai/schemastery';
import type {} from '@deepseek-ai/dsh-llm/types';
declare module '@deepseek-ai/dsh-llm/types' { interface LlmRequestPurposeMap { 'suishouji-suggestion':true } }
export const name:'suishouji-integrated';
export const inject:string[];
export interface Config { batchAiEnabled:Volatile<boolean>; batchCandidateLimit:Volatile<number> }
export const Config:z<{ batchAiEnabled?:boolean|null; batchCandidateLimit?:number|null }, Config>;
export function apply(ctx:Context,config:Config):void;
