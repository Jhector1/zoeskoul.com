import { createServer, createSecureContext, TLSSocket } from "node:tls";
import { createServer as plainServer } from "node:net";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import type { AddressInfo } from "node:net";

export const source = [
  "From: A Visitor <visitor@example.org>",
  "To: inbox@example.org",
  "Subject: Product inquiry",
  "Date: Mon, 01 Jun 2026 10:00:00 +0000",
  "Message-ID: <fixture@example.org>",
  "MIME-Version: 1.0",
  "Content-Type: multipart/mixed; boundary=part",
  "",
  "--part",
  "Content-Type: text/html; charset=utf-8",
  "",
  "<p>Hello there</p><script>alert(1)</script><img src='https://tracker.invalid/x'>",
  "--part",
  "Content-Type: text/plain; name=note.txt",
  "Content-Disposition: attachment; filename=note.txt",
  "Content-Transfer-Encoding: base64",
  "",
  "aGVsbG8=",
  "--part--",
  "",
].join("\r\n");

export async function fixture(dir: string) {
  const state = {
    folder: "INBOX",
    sent: "",
    draft: "",
    appends: 0,
    idle: true,
    upgraded: 0,
    plainAuth: 0,
    scanOk: true,
    seen: false,
    validity: 52,
    connections: 0,
    failAuth: false,
    drop: false,
    mail: [] as string[],
    accepted: 0,
    reads: 0,
  };
  const sockets = new Set<TLSSocket>();
  async function serve(protocol: "imap" | "smtp") {
    const server = createServer(
      { key: readFileSync(dir + "/key.pem"), cert: readFileSync(dir + "/mail.pem") },
      (socket) => {
        sockets.add(socket);
        socket.on("error", () => {}).once("close", () => sockets.delete(socket));
        state.connections++;
        const write = (text: string) => socket.write(text + "\r\n");
        const caps = "IMAP4rev1 UIDPLUS MOVE" + (state.idle ? " IDLE" : "");
        let selectedSource = source;
        write(protocol === "imap" ? "* OK [CAPABILITY " + caps + "] Ready" : "220 mail.example.org ready");
        let pending: { tag: string; size: number } | null = null;
        let buffer = "",
          data = false,
          letter = "",
          idle = "";
        socket.setEncoding("utf8");
        socket.on("data", (chunk) => {
          buffer += chunk;
          while (buffer.includes("\r\n")) {
            if (pending) {
              if (buffer.length < pending.size + 2) break;
              state.draft = buffer.slice(0, pending.size);
              state.appends++;
              buffer = buffer.slice(pending.size + 2);
              write(pending.tag + " OK [APPENDUID " + state.validity + " 6] appended");
              pending = null;
              continue;
            }
            const index = buffer.indexOf("\r\n"),
              line = buffer.slice(0, index);
            buffer = buffer.slice(index + 2);
            if (protocol === "smtp") {
              if (data) {
                if (line !== ".") {
                  letter += line + "\n";
                  continue;
                }
                state.mail.push(letter);
                data = false;
                if (state.drop) {
                  socket.destroy();
                  return;
                }
                state.accepted++;
                write("250 queued");
              } else if (line.startsWith("EHLO")) write("250-mail.example.org\r\n250 AUTH PLAIN");
              else if (line.startsWith("AUTH PLAIN "))
                write(state.failAuth ? "535 auth failed" : "235 welcome");
              else if (line === "DATA") {
                write("354 send data");
                data = true;
              } else if (line === "QUIT") socket.end("221 closing\r\n");
              else write("250 OK");
              continue;
            }
            if (line === "DONE") {
              write(idle + " OK idle ended");
              continue;
            }
            const tag = line.split(" ")[0],
              command = line.slice(tag.length + 1).toUpperCase();
            if (command === "CAPABILITY") write("* CAPABILITY " + caps);
            else if (command.startsWith("LOGIN")) {
              if (state.failAuth) {
                write(tag + " NO [AUTHENTICATIONFAILED] invalid");
                continue;
              }
            } else if (command === 'LIST "" ""') {
              write('* LIST (\\Noselect) "/" ""');
            } else if (command.startsWith("LIST")) {
              write('* LIST (\\HasNoChildren) "/" "INBOX"');
              write('* LIST (\\Sent) "/" "Sent"');
              write('* LIST (\\Drafts) "/" "Drafts"');
              write('* LIST (\\Trash) "/" "Trash"');
            } else if (/^(EXAMINE|SELECT)/.test(command)) {
              write("* FLAGS (\\Seen \\Flagged)");
              selectedSource = command.includes("DRAFTS")
                ? state.draft
                : command.includes("SENT")
                  ? state.sent
                  : command.includes(state.folder)
                    ? source
                    : "";
              write("* " + (selectedSource ? "1" : "0") + " EXISTS");
              write("* OK [UIDVALIDITY " + state.validity + "] validity");
              write("* OK [UIDNEXT 7] next");
            } else if (command.includes("FETCH")) {
              const flags = " FLAGS (" + (state.seen ? "\\Seen" : "") + ")";
              if (command.includes("BODY")) {
                state.reads++;
                write(
                  "* 1 FETCH (UID 6" +
                    flags +
                    " BODY[] {" +
                    Buffer.byteLength(selectedSource) +
                    "}\r\n" +
                    selectedSource +
                    ")",
                );
              } else
                write(
                  "* 1 FETCH (UID 6" + flags + " RFC822.SIZE " + Buffer.byteLength(selectedSource) + ")",
                );
            } else if (command.includes("MOVE")) {
              state.folder = command.includes("TRASH") ? "TRASH" : "INBOX";
              write("* 1 EXPUNGE");
            } else if (command.includes("STORE")) state.seen = command.includes("+FLAGS");
            else if (command === "IDLE") {
              idle = tag;
              write("+ idling");
              continue;
            } else if (command.startsWith("APPEND")) {
              pending = { tag, size: Number(command.match(/\{(\d+)\+?\}$/)?.[1]) };
              write("+ ready for literal");
              continue;
            } else if (command.includes("SEARCH")) {
              const messageId = selectedSource.match(/^Message-ID:\s*(<[^>]+>)/im)?.[1];
              write(messageId && command.includes(messageId.toUpperCase()) ? "* SEARCH 6" : "* SEARCH");
            } else if (command === "LOGOUT") {
              socket.end("* BYE\r\n" + tag + " OK logout\r\n");
              continue;
            }
            write(tag + " OK completed");
          }
        });
      },
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return server;
  }
  const imap = await serve("imap"),
    smtp = await serve("smtp");
  const scanner = plainServer((socket) => {
    let input = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      input = Buffer.concat([input, Buffer.from(chunk)]);
      if (input.length < 18 || !input.subarray(-4).equals(Buffer.alloc(4))) return;
      const ok =
        state.scanOk &&
        input.subarray(0, 10).toString() === "zINSTREAM\0" &&
        input.readUInt32BE(10) === input.length - 18;
      socket.end(ok ? "stream: OK\0" : "stream: rejected FOUND\0");
    });
  });
  scanner.listen(dir + "/scan");
  await once(scanner, "listening");
  const secureContext = createSecureContext({
    key: readFileSync(dir + "/key.pem"),
    cert: readFileSync(dir + "/mail.pem"),
  });
  const start = plainServer((socket) => {
    socket.on("error", () => {});
    socket.write("220 mail.example.org ready\r\n");
    socket.on("data", function command(chunk) {
      const text = chunk.toString();
      if (text.startsWith("EHLO")) socket.write("250-mail.example.org\r\n250 STARTTLS\r\n");
      else if (text === "STARTTLS\r\n") {
        socket.off("data", command);
        socket.write("220 Ready\r\n");
        const secure = new TLSSocket(socket, { isServer: true, secureContext });
        sockets.add(secure);
        secure.on("error", () => {}).once("close", () => sockets.delete(secure));
        secure.on("data", (line) => {
          const command = line.toString();
          if (command.startsWith("EHLO")) secure.write("250-mail.example.org\r\n250 AUTH PLAIN\r\n");
          else if (command.startsWith("AUTH PLAIN ")) {
            state.upgraded++;
            secure.write("235 welcome\r\n");
          } else secure.end("221 closing\r\n");
        });
      } else {
        if (text.startsWith("AUTH")) state.plainAuth++;
        socket.destroy();
      }
    });
  });
  start.listen(0, "127.0.0.1");
  await once(start, "listening");
  return {
    state,
    start: (start.address() as AddressInfo).port,
    imap: (imap.address() as AddressInfo).port,
    smtp: (smtp.address() as AddressInfo).port,
    close() {
      for (const s of sockets) s.destroy();
      imap.close();
      smtp.close();
      start.close();
      scanner.close();
    },
  };
}
