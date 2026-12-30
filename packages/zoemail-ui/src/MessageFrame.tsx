"use client";
import { useState } from "react";
import type { Call } from "./types";
export function MessageFrame({
  html,
  width = "100%",
  published = false,
}: {
  html: string;
  width?: string;
  published?: boolean;
}) {
  const policy =
    "default-src 'none'; img-src data:" +
    (published ? " https:" : "") +
    "; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
  return (
    <iframe
      sandbox=""
      referrerPolicy="no-referrer"
      title="Email preview"
      style={{ width, maxWidth: "100%", border: 0, height: "55vh", background: "white" }}
      srcDoc={
        '<meta http-equiv="Content-Security-Policy" content="' +
        policy +
        '"><meta name="viewport" content="width=device-width"><style>body{font:16px/1.5 system-ui;overflow-wrap:anywhere}img,table{max-width:100%}img{height:auto}pre{white-space:pre-wrap}</style>' +
        html
      }
    />
  );
}
export function Body({
  letter,
  call,
}: {
  letter: { body: string; html?: string; blocked?: boolean; id: string; boxId: string };
  call: Call;
}) {
  const [plain, toggle] = useState(false),
    [html, set] = useState(letter.html),
    [status, report] = useState("");
  return (
    <>
      {html && (
        <div className="tools">
          <button onClick={() => toggle(!plain)}>{plain ? "Formatted" : "Plain text"}</button>
          {letter.blocked && !plain && (
            <button
              disabled={!!status}
              onClick={async () => {
                if (
                  !confirm(
                    "Request approved external images? The sender may learn that you opened this email.",
                  )
                )
                  return;
                report("Checking…");
                try {
                  set(
                    (await call<{ html: string }>("images", { boxId: letter.boxId, id: letter.id })).html,
                  );
                  report("Only approved, scanned images can appear.");
                } catch {
                  report("Images unavailable");
                }
              }}
            >
              Load external images
            </button>
          )}
          {status}
        </div>
      )}
      {html && !plain ? <MessageFrame html={html} /> : <pre>{letter.body || "No readable text."}</pre>}
    </>
  );
}
