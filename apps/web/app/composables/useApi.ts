type Json = Record<string, any> | any[];

export const useApi = () => {
  const config = useRuntimeConfig();
  const base = config.public.apiBase as string;

  const request = async <T = any>(path: string, opts: { method?: string; body?: Json } = {}): Promise<T> => {
    const res = await fetch(`${base}${path}`, {
      method: opts.method ?? 'GET',
      headers: opts.body ? { 'content-type': 'application/json' } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'include',
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) {
      // 契约 1.2 错误体 { error: { code, message } } 与旧扁平体都认
      const err: any = new Error(data?.error?.message ?? data?.message ?? `请求失败（${res.status}）`);
      err.status = res.status;
      err.code = data?.error?.code ?? data?.code;
      err.data = data;
      throw err;
    }
    return data as T;
  };

  /** multipart 上传：浏览器自己带 boundary，不能手动设 content-type */
  const upload = async <T = any>(path: string, form: FormData): Promise<T> => {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      body: form,
      credentials: 'include',
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) {
      const err: any = new Error(data?.message ?? `请求失败（${res.status}）`);
      err.status = res.status;
      err.code = data?.code;
      err.data = data;
      throw err;
    }
    return data as T;
  };

  return {
    get: <T = any>(p: string) => request<T>(p),
    post: <T = any>(p: string, body: Json = {}) => request<T>(p, { method: 'POST', body }),
    put: <T = any>(p: string, body: Json = {}) => request<T>(p, { method: 'PUT', body }),
    patch: <T = any>(p: string, body: Json = {}) => request<T>(p, { method: 'PATCH', body }),
    del: <T = any>(p: string) => request<T>(p, { method: 'DELETE' }),
    upload,
  };
};
