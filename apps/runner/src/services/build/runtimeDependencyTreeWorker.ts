// Shared full-byte dependency tree algorithm. No service state or credentials.
// Preserve the existing cache digest order by default. The release identity
// uses bytewise UTF-8 order so different host locales cannot change it.
export const ATTESTATION_WORKER = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parentPort, workerData } = require('node:worker_threads');
const { root, options, maxFiles, maxBytes } = workerData;
const failed = reason => ({ ok: false, reason });
function same(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.mode === b.mode &&
    a.nlink === b.nlink && a.size === b.size &&
    a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}
function scan() {
  let st, canonical;
  try {
    st = fs.lstatSync(root, { bigint: true });
    if (!st.isDirectory() || st.isSymbolicLink()) return failed('root-unavailable');
    canonical = fs.realpathSync.native(root);
  } catch { return failed('root-unavailable'); }
  const digest = createHash('sha256');
  const buffer = Buffer.alloc(256 * 1024);
  let bytes = 0, files = 0;
  function walk(dir, prefix, before) {
    const children = fs.readdirSync(dir, { withFileTypes: true })
      .sort((a,b) => options.portableOrder ? Buffer.compare(Buffer.from(a.name),Buffer.from(b.name)) : a.name.localeCompare(b.name));
    for (const child of children) {
      if (++files > maxFiles) return 'file-limit';
      const filename = path.join(dir, child.name);
      const relative = prefix ? prefix + '/' + child.name : child.name;
      const info = fs.lstatSync(filename, { bigint: true });
      if (info.isSymbolicLink()) {
        const target = fs.readlinkSync(filename);
        if (path.isAbsolute(target)) return 'unsafe-link';
        let resolved;
        try { resolved = fs.realpathSync.native(filename); } catch { return 'unsafe-link'; }
        if (resolved !== canonical && !resolved.startsWith(canonical + path.sep)) return 'unsafe-link';
        if (!same(info, fs.lstatSync(filename, { bigint: true }))) return 'read-failure';
        digest.update('L\0' + relative + '\0' + target + '\0');
      } else if (info.isDirectory()) {
        digest.update('D\0' + relative + '\0');
        const error = walk(filename, relative, info);
        if (error) return error;
      } else if (info.isFile()) {
        if (!options.allowExternalHardlinks && info.nlink > 1n) return 'external-hardlink';
        if (info.size < 0n || info.size > BigInt(maxBytes - bytes)) return 'byte-limit';
        const size = Number(info.size);
        bytes += size;
        digest.update('F\0' + relative + '\0' + (Number(info.mode) & 0o111) + '\0' + size + '\0');
        if (!options.metadataOnly) {
          // Never follow a substituted final-component link or block on a FIFO.
          // Pin the inode, validate identity, and hash exactly the declared bytes.
          const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
          try {
            const opened = fs.fstatSync(fd, { bigint: true });
            if (!opened.isFile() || !same(info, opened)) return 'read-failure';
            let read = 0;
            while (read < size) {
              const n = fs.readSync(fd, buffer, 0, Math.min(buffer.length, size - read), null);
              if (n <= 0) return 'read-failure';
              digest.update(buffer.subarray(0,n)); read += n;
            }
            if (fs.readSync(fd, buffer, 0, 1, null) !== 0 ||
                !same(opened, fs.fstatSync(fd, { bigint: true }))) return 'read-failure';
          } finally { fs.closeSync(fd); }
        }
      } else return 'unsupported-entry';
    }
    // Detect directory-entry replacements during traversal. These are extra
    // stability checks, not a substitute for reading any regular file's bytes.
    if (!same(before, fs.lstatSync(dir, { bigint: true }))) return 'read-failure';
    return null;
  }
  try {
    const error = walk(root, '', st);
    if (error) return failed(error);
    return { ok: true, tree: { digest: digest.digest('hex'), bytes, files } };
  } catch { return failed('read-failure'); }
}
parentPort.postMessage(scan());
`;
