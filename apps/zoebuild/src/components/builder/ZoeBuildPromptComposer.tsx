"use client";

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";

import {promptSuggestions} from "./zoePromptSuggestions";
import Tooltip from "@zoeskoul/learner-workspace/ui/Tooltip";
import composerStyles from "./ZoeBuildPromptComposer.module.css";
import {PROJECT_UPLOAD_ACCEPT,projectUploadKind} from "./projectMediaClient";
import {BOUNDED_ORIGINAL_BYTES} from "@/lib/build/originalMultipartPolicy";
import ZoeChatGeneratedImage from "../../app/[locale]/projects/[buildProjectId]/ZoeChatGeneratedImage";
import actionButtonStyles from "./ZoeBuildPromptActionButton.module.css";
import {usePathname} from "next/navigation";
import {isAiCreditShortage} from "@/lib/billing/creditShortage";
import {zoeBillingUrl,zoeCreditShortageBillingAction} from "@/lib/build/zoeAiBillingAction";
import ZoeBillingActionLinks from "./ZoeBillingActionLinks";
import MediaCreditReservationGuide,{type MediaCreditGuide} from "../../app/[locale]/billing/MediaCreditReservationGuide";
import {formatCustomerCredits} from "../../app/[locale]/billing/customerCreditDisplay";
import { syncZoeComposerLayout } from "./zoeComposerLayout";
import {prepareZoePastedText,ZOE_PASTED_TEXT_INSTRUCTION} from "./zoePastedTextAttachment";
import { shouldSubmitZoePromptOnEnter } from "@/lib/build/zoePromptEnterPolicy";
import type { ZoeComposerRequestPhase } from "@/lib/build/zoeAssistantRequestControl";

export const ZOEBUILD_COMPOSER_MAX_MEDIA_FILES = 4;

export type ZoeBuildPromptSubmission = Readonly<{
  prompt: string;
  files: readonly File[];
}>;

function isSupportedPromptFile(file: File) {
  return (
    file.type.startsWith("image/") ||
    file.type.startsWith("audio/") ||
    file.type.startsWith("video/")
  );
}

function voiceExtension(mimeType: string) {
  if (mimeType.includes("mp4")) return "m4a";
  if (mimeType.includes("ogg")) return "ogg";
  return "webm";
}

/** Local-only preview; the existing submission still receives the original File. */
function ComposerImagePreview({file, onRemove}: {file: File; onRemove: () => void}) {
  const [preview, setPreview] = useState<{file: File; url: string | null} | null>(null);
  useEffect(() => {
    let url: string;
    try {
      url = URL.createObjectURL(file);
    } catch {
      setPreview({file, url: null});
      return;
    }
    setPreview({file, url});
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const current = preview?.file === file ? preview : null;
  return (
    <div className={composerStyles.imageAttachment} role="group" aria-label={`Attached image: ${file.name}`}>
      <div className={composerStyles.imagePreview}>
        {current?.url ? (
          <ZoeChatGeneratedImage key={current.url} origin="uploaded" previewPath={current.url} />
        ) : (
          <span className={composerStyles.previewPlaceholder} role="status">
            {current ? "Preview unavailable" : "Loading image"}
          </span>
        )}
      </div>
      <button type="button" className={composerStyles.removeImage}
        aria-label={`Remove ${file.name}`} title={`Remove ${file.name}`} onClick={onRemove}>
        ×
      </button>
    </div>
  );
}

export function ZoeBuildPromptComposer(props: {
  onPrompt: (
    submission: ZoeBuildPromptSubmission,
    accept: () => void,
  ) => void | Promise<void>;
  /** Editor clears only after the parent confirms durable acceptance. */
  acceptanceManaged?: boolean;
  requestPhase?: ZoeComposerRequestPhase | null;
  onCancel?: () => void;
  placeholder?: string;
  variant?: "home";
  submissionDisabled?: boolean;
  draftProjectId?: string;
  projectIdeas?:readonly string[];
  messageDraft?: Readonly<{ text: string; reattachMedia: boolean }>;
}) {
  const [value, setValue] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  // The editor is keyed by project, never by revision or watcher state.
  // Keep unsent text separate from the immutable billing attempt journal.
  const draftKey = props.draftProjectId ? `zoebuild:unsent:v1:${props.draftProjectId}` : null;
  const [restoredKey, setRestoredKey] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (!draftKey) return;
    try { setValue(window.sessionStorage.getItem(draftKey) ?? ""); }
    catch { /* Storage is optional for drafting. */ }
    setRestoredKey(draftKey);
  }, [draftKey]);
  useLayoutEffect(() => {
    if (!draftKey || draftKey !== restoredKey) return;
    try {
      if (value) window.sessionStorage.setItem(draftKey, value);
      else window.sessionStorage.removeItem(draftKey);
    } catch { /* Keep the in-memory draft even if storage is unavailable. */ }
  }, [draftKey, restoredKey, value]);
  const pastedTextFiles=useRef(new WeakSet<File>());
  const [busy, setBusy] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const requestActive = busy || Boolean(props.requestPhase);
  const sendBlocked = requestActive || props.submissionDisabled;
  const canCancel = props.requestPhase === "generating" && Boolean(props.onCancel);
  // React state updates are asynchronous. Ref blocks same-tick duplicate submits.
  const submitInFlightRef = useRef(false);
  // Do not erase a newer draft if the user edits while the prior request resolves.
  const draftRevisionRef = useRef(0);
  const [outOfCredits,setOutOfCredits]=useState(false);
  const pathname=usePathname();
  const segment=pathname?.split("/")[1];
  const billingLocale=segment==="fr"||segment==="ht"?segment:"en";
  const [creditStatus,setCreditStatus]=useState<{label:string; accessInactive:boolean;mediaCreditGuide?:MediaCreditGuide|null}|null>(null);
  useEffect(()=>{
    let active=true;
    const reload=async()=>{
      try{
        const response=await fetch("/api/billing/credits",{credentials:"same-origin",cache:"no-store"});
        if(!response.ok){if(active)setCreditStatus(null);return;}
        const data=await response.json() as {subscriptionAvailableUnits:string;purchasedAvailableUnits:string;meteringStatus:string;unit:string;mediaCreditGuide?:MediaCreditGuide|null;aiAccess?:{canGenerateWithAi:boolean;canEditWithAi:boolean};walletFrozen?:boolean;freeAccountIssue?:"eligibility"|"funding"|"storage";freeAccount?:{kind:"active"|"eligible";availableUnits:string|null};freeTextAccess?:{chat:boolean;website:boolean;edit:boolean};textReadiness?:{chat:boolean;website:boolean;edit:boolean};localTextAcceptance?:{state:"ready"|"blocked";funding:"free"|"paid";freeAvailableUnits:string|null;chat:boolean;website:boolean;edit:boolean}};
        if(!active)return;
        if(data.unit!=="ledger_unit"){setCreditStatus(null);return;}
        const units=(BigInt(data.subscriptionAvailableUnits)+BigInt(data.purchasedAvailableUnits)).toString();
        const localText = data.localTextAcceptance;
        const free = data.freeAccount;
        const credits=free ? (free.availableUnits===null?"Unavailable":formatCustomerCredits(free.availableUnits,billingLocale)) : formatCustomerCredits(units,billingLocale);
        const localAvailable = localText?.state === "ready" && (props.variant === "home" ? localText.website : localText.chat || localText.edit || localText.website);
        const accessInactive = localText ? !localAvailable : free ? !(props.variant === "home" ? data.freeTextAccess?.website : (data.freeTextAccess?.chat || data.freeTextAccess?.edit || data.freeTextAccess?.website)) : props.variant === "home" ? data.aiAccess?.canGenerateWithAi !== true : data.aiAccess?.canEditWithAi !== true;
        const serviceReady=props.variant==="home"?data.textReadiness?.website:data.textReadiness?.edit;
        const creditWarning=data.walletFrozen ? "spending restricted" : localText ? (localAvailable?null:"local text setup unavailable")
          : serviceReady===false ? (props.variant==="home"?"AI generation temporarily unavailable":"AI editing temporarily unavailable")
          : accessInactive ? "generation access inactive" : null;
        setCreditStatus({label:`${data.textReadiness?.chat===false?"Chat temporarily unavailable":"Free chat"} · ${data.freeAccountIssue?(units==="0"?"Free allowance not confirmed":`${credits} paid build credits · Free allowance not confirmed`):`${credits} build credits`}${creditWarning ? ` · ${creditWarning}` : ""}`,accessInactive,mediaCreditGuide:data.mediaCreditGuide});
      }catch{if(active)setCreditStatus(null); /* No stale balance claim if unavailable. */}
    };
    void reload();const onFocus=()=>{if(document.visibilityState==="visible")void reload();};
    window.addEventListener("focus",onFocus);
    return ()=>{active=false;window.removeEventListener("focus",onFocus);};
  },[billingLocale, props.variant, requestActive]);
  const [recording, setRecording] = useState(false);
  const [promptError, setPromptError] =
    useState<string | null>(null);

  const promptInputRef = useRef<HTMLTextAreaElement | null>(null);
  const composerRowRef = useRef<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLTextAreaElement | null>(null);
  const leadingActionRef = useRef<HTMLDivElement | null>(null);
  const trailingActionsRef = useRef<HTMLDivElement | null>(null);
  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const consumedMessageDraft = useRef<typeof props.messageDraft>(undefined);
  useEffect(() => {
    const draft = props.messageDraft;
    if (!draft || consumedMessageDraft.current === draft) return;
    consumedMessageDraft.current = draft;
    if (submitInFlightRef.current || recording || files.length || value.trim()) {
      setPromptError("Finish or clear your current draft before reusing a message.");
      return;
    }
    draftRevisionRef.current += 1;
    setValue(draft.text);
    setPromptError(draft.reattachMedia ? "Original attachments are not included. Reattach the original media if needed." : null);
    promptInputRef.current?.focus();
  }, [props.messageDraft, recording, files.length, value]);
  // Measure before paint, at the compact width even when already expanded.
  // Preserve the actual input node, caret, selection and durable draft contract.
  useLayoutEffect(() => {
    const row = composerRowRef.current;
    const textarea = promptInputRef.current;
    const measure = measureRef.current;
    const leading = leadingActionRef.current;
    const trailing = trailingActionsRef.current;
    if (!row || !textarea || !measure || !leading || !trailing) return;
    const resize = () => syncZoeComposerLayout({
      row, textarea, measure, leading, trailing,
      hasAttachments: files.length > 0,
    });
    resize();
    // Observe width changes, not the height animation itself.
    let width = row.clientWidth;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      if (row.clientWidth === width) return;
      width = row.clientWidth;
      resize();
    });
    observer?.observe(row);
    window.addEventListener("resize", resize);
    document.fonts?.addEventListener("loadingdone", resize);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", resize);
      document.fonts?.removeEventListener("loadingdone", resize);
    };
  }, [value, files.length, props.variant]);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const voiceStreamRef = useRef<MediaStream | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    return () => {
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        recorder.stop();
      }
      voiceStreamRef.current
        ?.getTracks()
        .forEach((track) => track.stop());
    };
  }, []);

  function addFiles(incoming: readonly File[]) {
    draftRevisionRef.current += 1;
    const supported = incoming.filter(file=>props.variant==="home"?isSupportedPromptFile(file):file.size<=BOUNDED_ORIGINAL_BYTES&&projectUploadKind(file)!==null);

    if (supported.length !== incoming.length) {
      setPromptError(
        props.variant==="home"?"Only image, video, and audio files can be added.":"Choose a supported image, MP4 or document up to 64 MiB.",
      );
    } else {
      setPromptError(null);
    }

    setFiles((current) => {
      const next = [...current, ...supported];

      if (next.length > ZOEBUILD_COMPOSER_MAX_MEDIA_FILES) {
        setPromptError(
          `Add at most ${ZOEBUILD_COMPOSER_MAX_MEDIA_FILES} media files per request.`,
        );
      }

      return next.slice(0, ZOEBUILD_COMPOSER_MAX_MEDIA_FILES);
    });
  }

  function chooseMedia(event: ChangeEvent<HTMLInputElement>) {
    addFiles(Array.from(event.target.files ?? []));
    event.target.value = "";
  }

  function removeFile(index: number) {
    draftRevisionRef.current += 1;
    setFiles((current) =>
      current.filter((_file, fileIndex) => fileIndex !== index),
    );
  }

  async function toggleVoiceRecording() {
    if (recording) {
      recorderRef.current?.stop();
      return;
    }

    if (
      typeof MediaRecorder === "undefined" ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      setPromptError(
        "Voice recording is not supported in this browser. You can upload an audio file instead.",
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
      });
      const recorder = new MediaRecorder(stream);

      voiceStreamRef.current = stream;
      recorderRef.current = recorder;
      voiceChunksRef.current = [];

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          voiceChunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        const mimeType =
          recorder.mimeType ||
          voiceChunksRef.current[0]?.type ||
          "audio/webm";

        const blob = new Blob(voiceChunksRef.current, {
          type: mimeType,
        });

        if (blob.size > 0) {
          addFiles([
            new File(
              [blob],
              `voice-${Date.now()}.${voiceExtension(mimeType)}`,
              { type: mimeType },
            ),
          ]);
        }

        stream.getTracks().forEach((track) => track.stop());
        voiceChunksRef.current = [];
        voiceStreamRef.current = null;
        recorderRef.current = null;
        setRecording(false);
      };

      recorder.start();
      setPromptError(null);
      setRecording(true);
    } catch {
      voiceStreamRef.current
        ?.getTracks()
        .forEach((track) => track.stop());
      voiceStreamRef.current = null;
      recorderRef.current = null;
      setRecording(false);
      setPromptError(
        "Microphone access was not available. You can upload an audio file instead.",
      );
    }
  }

  async function submitPrompt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (submitInFlightRef.current) return;
    if (sendBlocked) return;
    const prompt = value.trim() || (files.some(file=>pastedTextFiles.current.has(file))?ZOE_PASTED_TEXT_INSTRUCTION:"");
    if (!prompt && files.length === 0) return;
    const submittedRevision = draftRevisionRef.current;
    const submittedValue = value;
    const submittedFiles = files;
    submitInFlightRef.current = true;
    setBusy(true);
    setAccepted(false);
    setPromptError(null);
    setOutOfCredits(false);

    let clearedRevision: number | null = null;
    let acknowledged = false;
    let settled = false;
    const accept = () => {
      if (acknowledged || settled) return;
      acknowledged = true;
      setAccepted(true);
      if (draftRevisionRef.current === submittedRevision) {
        setValue("");
        setFiles([]);
        clearedRevision = ++draftRevisionRef.current;
      }
    };
    try {
      await props.onPrompt({prompt, files:submittedFiles}, accept);
      // Home/legacy consumers retain their existing completion contract.
      // The editor must explicitly acknowledge a durable user turn.
      if (!props.acceptanceManaged) accept();
    } catch (error) {
      // Preserve the original text and attachments on a rejected request,
      // including credit shortage, without touching a newer draft.
      if (clearedRevision !== null && draftRevisionRef.current === clearedRevision) {
        draftRevisionRef.current += 1;
        setValue(submittedValue);
        setFiles(submittedFiles);
      }
      if(isAiCreditShortage(error)) {
        setOutOfCredits(true);
        return;
      }
      setPromptError(
        error instanceof Error
          ? error.message
          : "Zoé could not process this request.",
      );
    } finally {
      settled = true;
      submitInFlightRef.current = false;
      setBusy(false);
      setAccepted(false);
    }
  }

  const canSubmit = Boolean(value.trim()) || files.length > 0;

  const isHome = props.variant === "home";
  const [showIdeas,setShowIdeas]=useState(false);
  const [composing,setComposing]=useState(false);
  const suggestions=showIdeas&&!composing&&!busy&&!recording&&!files.length
    ?(!value&&props.projectIdeas ? props.projectIdeas : promptSuggestions(value,isHome)):[];
  function acceptIdea(idea:string){
    if(!suggestions.includes(idea)||submitInFlightRef.current)return;
    draftRevisionRef.current+=1;
    setValue(idea);
    promptInputRef.current?.focus();
    setShowIdeas(false);
  }
  const promptInput = (
    <textarea
      ref={promptInputRef}
      className="zb-prompt-textarea"
      value={value}
      onCompositionStart={()=>setComposing(true)}
      onCompositionEnd={()=>setComposing(false)}
      onFocus={()=>setShowIdeas(true)}
      onSelect={event=>{
        const input=event.currentTarget;
        setShowIdeas(input.selectionStart===input.value.length&&input.selectionEnd===input.value.length);
      }}
      onChange={(event) => {
        draftRevisionRef.current += 1;
        setShowIdeas(event.target.selectionStart===event.target.value.length);
        setValue(event.target.value);
      }}
      onPaste={(event) => {
        // The homepage still accepts only its existing multimodal inputs.
        if(isHome||event.clipboardData.files.length)return;
        const text=event.clipboardData.getData("text/plain");
        const result=prepareZoePastedText(text,busy?0:ZOEBUILD_COMPOSER_MAX_MEDIA_FILES-files.length);
        if(result.kind==="inline")return;
        event.preventDefault();
        if(result.kind==="blocked"){setPromptError(busy?"Finish the current request before attaching long pasted text. Your clipboard is unchanged.":result.message);return;}
        pastedTextFiles.current.add(result.file);
        addFiles([result.file]);
      }}
      onKeyDown={(event) => {
        if(suggestions.length&&!event.nativeEvent.isComposing&&event.nativeEvent.keyCode!==229){
          if(event.key==="Escape"){setShowIdeas(false);return;}
          if(value&&event.key==="Tab"&&!event.shiftKey&&!event.metaKey&&!event.ctrlKey&&!event.altKey&&
             event.currentTarget.selectionStart===value.length){
            event.preventDefault();
            acceptIdea(suggestions[0]!);
            return;
          }
        }
        if (!shouldSubmitZoePromptOnEnter({
          key: event.key,
          shiftKey: event.shiftKey,
          isComposing: event.nativeEvent.isComposing,
          keyCode: event.nativeEvent.keyCode,
        })) return;
        event.preventDefault();
        // Reuse the canonical form submit and its duplicate protection.
        if (sendBlocked) return;
        if (!busy && !submitInFlightRef.current && canSubmit)
          event.currentTarget.form?.requestSubmit();
      }}
      placeholder={props.placeholder ?? ""}
      rows={1}
      aria-label="Tell Zoé what you want to build"
    />
  );
  const attachedMedia = files.length > 0 ? (
    <div className={composerStyles.attachmentGrid} aria-label="Attached media">
      {files.map((file, index) => file.type.startsWith("image/") ? (
        <ComposerImagePreview key={`${file.name}-${file.size}-${index}`} file={file} onRemove={() => removeFile(index)} />
      ) : (
        <span className="zb-media-chip" key={`${file.name}-${file.size}-${index}`}>
          <span className="zb-media-chip-name" title={file.name}>
            {pastedTextFiles.current.has(file)?"Pasted text":`${file.type.startsWith("video/")?"Video":file.type.startsWith("audio/")?"Audio":"File"}: ${file.name}`}
          </span>
          <button type="button" aria-label={`Remove ${file.name}`} onClick={() => removeFile(index)}>
            ×
          </button>
        </span>
      ))}
    </div>
  ) : null;
  const feedback = (
    <>
      {outOfCredits ? (
        <aside role="alert" className="space-y-1.5 rounded-lg border border-amber-500/30 p-2.5 text-xs">
          <div className="font-semibold">Not enough AI credits for this request</div>
          <p>Your prompt and attachments are still here. Earlier AI steps may have used credits; check your wallet activity before retrying.</p>
          <ZoeBillingActionLinks action={zoeCreditShortageBillingAction(billingLocale)} showDetail={false}/>
        </aside>
      ) : null}
      {promptError ? <div className="zb-composer-error" role="alert">{promptError}</div> : null}
    </>
  );
  const mediaInput = (
    <input
      ref={mediaInputRef}
      className="zb-media-input"
      type="file"
      accept={props.variant==="home"?"image/*,video/*,audio/*":PROJECT_UPLOAD_ACCEPT}
      multiple
      onChange={chooseMedia}
      aria-label="Upload project attachments"
    />
  );
  const addMedia = (
    <Tooltip tip="Add files" side="top">
      <button
        type="button"
        className="zb-media-button"
        onClick={() => mediaInputRef.current?.click()}
        disabled={busy}
        aria-label="Add files"
      >
        <svg className="zb-composer-action-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
          <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
        </svg>
      </button>
    </Tooltip>
  );
  const recordVoice = (
    <Tooltip tip={isHome?"Record voice":"Voice attachments are not supported in the editor yet"} side="top">
      <button
        type="button"
        className="zb-media-button"
        onClick={toggleVoiceRecording}
        disabled={requestActive||!isHome}
        aria-label="Record voice"
      >
        <svg className="zb-composer-action-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
          <rect x="9" y="3" width="6" height="11" rx="3" stroke="currentColor" strokeWidth="1.8" />
          <path d="M6.5 11.5v.5a5.5 5.5 0 0 0 11 0v-.5M12 17.5V21M9 21h6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      </button>
    </Tooltip>
  );
  const actionLabel = canCancel ? "Stop request" : props.requestPhase === "stopping"
    ? "Stopping request…" : props.requestPhase === "saving" ? "Saving changes…"
    : props.requestPhase === "reconnecting" ? "Synchronizing server status…"
    : requestActive ? (accepted ? "Working…" : "Preparing request…") : "Send message";
  const buildButton = (
    <Tooltip tip={actionLabel} side="top">
      <button
        type={requestActive ? "button" : "submit"}
        className={`zb-build-button ${actionButtonStyles.circle}`}
        aria-label={actionLabel}
        aria-busy={requestActive}
        disabled={!canCancel && (sendBlocked || !canSubmit)}
        onClick={canCancel ? props.onCancel : undefined}
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
          {props.requestPhase ? <rect x="7" y="7" width="10" height="10" rx="1" fill="currentColor" /> :
            <path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />}
        </svg>
      </button>
    </Tooltip>
  );
  return (
    <div className="zb-composer-wrap">
      <form
        className={`zb-prompt-composer ${composerStyles.rowComposer}`}
        data-density={isHome ? "roomy" : "compact"}
        onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))setShowIdeas(false);}}
        onSubmit={submitPrompt}
      >
        {feedback}
        {suggestions.length>0?<div className={composerStyles.suggestions} role="group" aria-label={!value&&props.projectIdeas?"Project suggestions":"Prompt suggestions"}>
          {suggestions.map((idea,i)=><button key={idea} type="button" onMouseDown={e=>e.preventDefault()}
            onClick={()=>acceptIdea(idea)}>{value&&i===0?<kbd>Tab</kbd>:null}{idea}</button>)}
        </div>:null}
        <div ref={composerRowRef} className={composerStyles.composerRow}>
          {mediaInput}
          {attachedMedia}
          <div ref={leadingActionRef} className={composerStyles.leadingAction}>{addMedia}</div>
          {promptInput}
          <textarea
            ref={measureRef}
            className={`zb-prompt-textarea ${composerStyles.measureTextarea}`}
            aria-hidden="true"
            tabIndex={-1}
            readOnly
            rows={1}
          />
          <div ref={trailingActionsRef} className={`zb-composer-actions zb-prompt-actions ${composerStyles.trailingActions}`}>
            {recordVoice}
            {buildButton}
          </div>
        </div>
        {creditStatus ? <p className={composerStyles.creditStatus} aria-live="polite">{creditStatus.label}{" · "}<a className="underline" href={zoeBillingUrl(billingLocale,creditStatus.accessInactive ? "access" : "wallet")} target="_blank" rel="noopener noreferrer">{creditStatus.accessInactive ? "Manage access" : "Billing"} ↗</a></p> : null}
        {creditStatus?.mediaCreditGuide&&<div className="px-2"><MediaCreditReservationGuide guide={creditStatus.mediaCreditGuide} locale={billingLocale}/></div>}
      </form>
    </div>
  );
}
