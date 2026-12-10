/**
 * One small request helper for the Auth0 Management API, used by the tenant setup script for the
 * settings steps. It keeps the HTTP status, the Auth0 error code and the message of a failed call,
 * so `explainFailure` (tenantSettings.ts) can tell the person running the script what to fix.
 */

export class ManagementRequestError extends Error {
    /** HTTP status, or 0 when Auth0 could not be reached at all. */
    status: number;
    /** Auth0's `errorCode` or `error` value, for example `insufficient_scope`. */
    code: string;
    method: string;
    path: string;

    // Plain fields, no parameter properties: the scripts run with Node's type stripping, which does not allow them.
    constructor(status: number, code: string, message: string, method: string, path: string) {
        super(message);
        this.name = "ManagementRequestError";
        this.status = status;
        this.code = code;
        this.method = method;
        this.path = path;
    }
}

export type ManagementRequest = (
    method: "GET" | "PATCH",
    path: string,
    body?: unknown,
) => Promise<unknown>;

/** Builds a request function for one tenant. The token is used only for these calls. */
export function createManagementRequest(domain: string, token: string): ManagementRequest {
    return async (method, path, body) => {
        let response: Response;
        try {
            response = await fetch(`https://${domain}/api/v2/${path}`, {
                method,
                headers: {
                    authorization: `Bearer ${token}`,
                    "content-type": "application/json",
                },
                body: body === undefined ? undefined : JSON.stringify(body),
                signal: AbortSignal.timeout(20_000),
            });
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            throw new ManagementRequestError(0, "network", reason, method, path);
        }

        const text = await response.text();
        let json: unknown = null;
        try {
            json = text ? JSON.parse(text) : null;
        } catch {
            json = null;
        }
        if (!response.ok) {
            const info = (json ?? {}) as { errorCode?: string; error?: string; message?: string };
            throw new ManagementRequestError(
                response.status,
                info.errorCode ?? info.error ?? "unknown",
                info.message ?? (text || response.statusText),
                method,
                path,
            );
        }
        return json;
    };
}
