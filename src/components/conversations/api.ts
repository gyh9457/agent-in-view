export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function api<T>(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    method, signal,
    ...(body === undefined ? {} : {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new ApiError(response.status, error?.error ?? "请求失败，请重试。");
  }
  if (response.status === 204) return undefined as T;
  return response.json();
}

export const conversationListKey = ["conversations"];
export const conversationSearchKey = (query: string) => [...conversationListKey, query];
export const libraryKey = ["library"];
export const libraryQueryKey = (query: string) => ["library", query];
export const conversationArtifactsKey = (id: string) => ["artifact", id];
export const artifactKey = (id: string, artifactId: string) => ["artifact", id, artifactId];
export const conversationSnapshotsKey = ["conversation"];
export const conversationKey = (id: string) => [...conversationSnapshotsKey, id];

export const runTraceKey = (id: string, runId: string) => ["run-trace", id, runId];
