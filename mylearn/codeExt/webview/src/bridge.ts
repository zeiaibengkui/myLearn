interface VsCodeApi {
    postMessage(message: unknown): void;
    getState(): unknown;
    setState(state: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

const api = acquireVsCodeApi();

export function postMessage(message: unknown): void {
    api.postMessage(message);
}

export function onHostMessage<T = unknown>(listener: (message: T) => void): () => void {
    const handle = (event: MessageEvent) => listener(event.data);
    window.addEventListener("message", handle);
    return () => window.removeEventListener("message", handle);
}
