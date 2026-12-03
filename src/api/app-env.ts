import type { Deps } from './deps';

/** Tipos do contexto do Hono: bindings da Cloudflare e as dependências montadas por requisição. */
export type AppEnv = { Bindings: Env; Variables: { deps: Deps } };
