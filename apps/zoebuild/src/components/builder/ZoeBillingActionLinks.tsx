import type {ZoeAiBillingAction} from "@/lib/build/zoeAiBillingAction";

/** Navigation only, shared by durable chat replies and composer admission errors. */
export default function ZoeBillingActionLinks({action,showDetail=true}:Readonly<{action:ZoeAiBillingAction;showDetail?:boolean}>) {
  const linkClass="inline-flex items-center rounded-md border border-current/20 px-2.5 py-1.5 font-medium hover:bg-current/5 focus-visible:outline focus-visible:outline-2";
  return <div className="space-y-1.5 text-xs">
    <div role="group" aria-label="Billing actions" className="flex flex-wrap items-center gap-2">
      <a href={action.href} target="_blank" rel="noopener noreferrer" className={linkClass}>{action.label} ↗</a>
      {action.secondary?<a href={action.secondary.href} target="_blank" rel="noopener noreferrer" className={linkClass}>{action.secondary.label} ↗</a>:null}
    </div>
    {showDetail?<p className="opacity-70">{action.detail}</p>:null}
  </div>;
}
