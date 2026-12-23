"use client";

import type { WorkspaceSyncEntry } from "@zoeskoul/code-contracts";
import {
    isExportableV6Path, prepareV6FileDownload, prepareV6ZipDownload,
    V6_DOWNLOAD_BUDGET, type WorkspaceDownloadBudget,
    type V6DownloadEntry, type V6PreparedDownload,
} from "./workspaceDownloadV6";

export type V6DownloadSelection =
    | Readonly<{kind:"project";projectName:string}>
    | Readonly<{kind:"file" | "folder";path:string}>;

/**
 * Convert one authoritative source snapshot: the authenticated Runner for V6,
 * or an explicitly host-supplied acknowledged ZoeBuild source revision. Never
 * fall back to an unverified editor cache. Reject malformed data instead of
 * quietly omitting files or returning a partial archive.
 */
export function prepareV6SessionDownload(
    snapshot: readonly WorkspaceSyncEntry[], selection: V6DownloadSelection,
    budget:WorkspaceDownloadBudget = V6_DOWNLOAD_BUDGET,
): V6PreparedDownload {
    if (!Array.isArray(snapshot) || snapshot.length > budget.entries) {
        throw new Error("Workspace download exceeds its entry limit.");
    }
    const entries: V6DownloadEntry[] = [];
    let total = 0;
    for (const item of snapshot) {
        if (!item || typeof item.path !== "string") throw new Error("Invalid workspace snapshot entry.");
        // The Runner's private files are intentionally absent from its snapshot.
        // Defense in depth: skip recognized private paths if a newer Runner adds them.
        if (!isExportableV6Path(item.path)) continue;
        if (item.kind === "directory") {
            entries.push({kind:"directory",path:item.path});
            continue;
        }
        if (item.kind !== "file") throw new Error("Invalid workspace snapshot file type.");
        let bytes: Uint8Array;
        if ("encoding" in item && item.encoding === "base64") {
            const data = item.data;
            const sizeBytes = item.sizeBytes;
            if (typeof data !== "string" ||
                data.length > Math.ceil(budget.fileBytes / 3) * 4 || data.length % 4 !== 0 ||
                /[^A-Za-z0-9+/]/.test(data.slice(0,data.length-(data.endsWith("==")?2:data.endsWith("=")?1:0))) ||
                typeof sizeBytes !== "number" || !Number.isSafeInteger(sizeBytes) ||
                sizeBytes < 0 || sizeBytes > budget.fileBytes) {
                throw new Error("Invalid binary content in workspace snapshot.");
            }
            const binary = atob(data);
            if (binary.length !== sizeBytes || btoa(binary) !== data) {
                throw new Error("Corrupted binary content in workspace snapshot.");
            }
            bytes = new Uint8Array(binary.length);
            for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
        } else if ("content" in item && typeof item.content === "string") {
            bytes = new TextEncoder().encode(item.content);
        } else {
            throw new Error("Workspace snapshot is missing file contents.");
        }
        if (bytes.byteLength > budget.fileBytes) {
            throw new Error("A file exceeds the workspace export limit.");
        }
        total += bytes.byteLength;
        if (total > budget.totalBytes) {
            throw new Error("Workspace exceeds the browser export limit.");
        }
        entries.push({kind:"file",path:item.path,bytes});
    }
    if (selection.kind === "project") {
        return prepareV6ZipDownload(entries,{projectName:selection.projectName},budget);
    }
    if (!isExportableV6Path(selection.path)) {
        throw new Error("Invalid download selection.");
    }
    if (selection.kind === "folder") {
        return prepareV6ZipDownload(entries,{folderPath:selection.path},budget);
    }
    const file = entries.find(item => item.path === selection.path && item.kind === "file");
    if (!file) throw new Error("Selected file is not in the terminal snapshot.");
    return prepareV6FileDownload(file,budget);
}

/** Trigger a regular browser download; no data or URL is uploaded elsewhere. */
export function saveV6BrowserDownload(download: V6PreparedDownload): void {
    const buffer = new ArrayBuffer(download.bytes.byteLength);
    new Uint8Array(buffer).set(download.bytes);
    const blob = new Blob([buffer], {type: download.mimeType});
    const url = URL.createObjectURL(blob);
    try {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = download.filename;
        anchor.style.display = "none";
        document.body.appendChild(anchor);
        try { anchor.click(); }
        finally { anchor.remove(); }
    } finally {
        // Safari/Chrome need the object URL to survive the click dispatch.
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    }
}
