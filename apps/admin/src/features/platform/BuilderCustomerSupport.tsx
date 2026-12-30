import {useState,type FormEvent} from "react";
import {adminApi} from "@/lib/adminApi";
import {getProductionAppOrigin,getLocalAppOrigin} from "@zoeskoul/app-config";
import {Panel} from "@/components/ui";

type Customer={id:string;email:string|null;name:string|null};
export function BuilderCustomerSupport({apiOrigin}:{apiOrigin:string}){
  const [email,setEmail]=useState(""),[customer,setCustomer]=useState<Customer|null>(null),[reason,setReason]=useState(""),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
  const [sourceProject,setSourceProject]=useState("");
  const [refundEvent,setRefundEvent]=useState("");
  async function recoverRefund(){
    if(!customer || !/^evt_[A-Za-z0-9_]{1,150}$/.test(refundEvent.trim()))return;
    if(!window.confirm("Reconcile this verified historical refund for "+(customer.email??customer.id)+"? This does not issue a refund, cancel a subscription, or grant credits."))return;
    setBusy(true);setMessage("");
    try{
      const response=await adminApi(apiOrigin).raw("/api/admin/builder-plans/refund-recovery",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({userId:customer.id,eventId:refundEvent.trim(),confirm:"reconcile-existing-refund"})});
      const data=await response.json();
      if(!response.ok)throw Error(data.error??"Refund reconciliation failed.");
      if(data.kind==="reconciled")setMessage("Verified refund reconciled. Refunded funding has been retired; check the subscription separately.");
      else if(data.kind==="not_restricted")setMessage("Wallet is already unrestricted. No recovery was needed.");
      else if(data.kind==="frozen")setMessage("Wallet remains restricted; outstanding payment risk requires review.");
      else throw Error("Unknown recovery response. Check billing before retrying.");
    }catch(e){setMessage(e instanceof Error?e.message:"Refund reconciliation failed.");}
    finally{setBusy(false);}
  }
  async function command(action:"lookup"|"enter"|"transfer"){
    setBusy(true);setMessage("");
    try{
      const response=await adminApi(apiOrigin).raw("/api/admin/zoebuild-support",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,email,targetId:customer?.id,reason,confirmed:true,sourceProjectId:sourceProject})});
      const data=await response.json();
      if(!response.ok)throw Error(data.error??"Request failed.");
      if(action==="lookup"){setCustomer(data.customer);return;}
      if(action==="transfer"){setMessage("Copied source-only draft to "+customer?.email+".");setSourceProject("");return;}
      const url=new URL(data.action),local=window.location.origin===getLocalAppOrigin("admin");
      const expected=local?getLocalAppOrigin("zoebuild"):getProductionAppOrigin("zoebuild");
      if(url.origin!==expected||url.pathname!=="/api/auth/support/enter"||url.search||url.hash||typeof data.ticket!=="string"||!(/^[A-Za-z0-9_-]{42,45}$/).test(data.ticket))throw Error("Invalid support entry response.");
      // POST the single-use ticket; never put credentials in URLs or storage.
      const form=document.createElement("form");form.method="POST";form.action=url.toString();
      const ticket=document.createElement("input");ticket.type="hidden";ticket.name="ticket";ticket.value=data.ticket;
      form.appendChild(ticket);document.body.appendChild(form);form.submit();
    }catch(e){setMessage(e instanceof Error?e.message:"Request failed.");}
    finally{setBusy(false);}
  }
  function lookup(e:FormEvent){e.preventDefault();setCustomer(null);setRefundEvent("");void command("lookup");}
  return <Panel title="Customer workspaces" description="Manage customer ZoeBuild projects using a temporary, audited administrator session.">
    <form className="inline-filters" onSubmit={lookup}>
      <input aria-label="Customer email" type="email" required placeholder="Customer email" value={email} onChange={e=>{setEmail(e.target.value);setCustomer(null);setRefundEvent("");}}/>
      <button className="button button-secondary" disabled={busy}>Find customer</button>
    </form>
    {customer&&<div className="list-stack">
      <div className="list-row"><div><strong>{customer.name??customer.email}</strong><span>{customer.email}</span></div></div>
      <div className="list-row"><div><strong>Reconcile a historical refund</strong><span>Use a processed Stripe refund event for this customer. Payments verifies the original charge and refund before any ledger adjustment.</span></div></div>
      <label>Stripe refund event ID <input value={refundEvent} maxLength={154} onChange={e=>setRefundEvent(e.target.value)} placeholder="evt_…"/></label>
      <button className="button button-secondary" type="button" disabled={busy||!/^evt_[A-Za-z0-9_]{1,150}$/.test(refundEvent.trim())} onClick={()=>void recoverRefund()}>Reconcile existing refund</button>
      <label>Support ticket / reason <input value={reason} maxLength={160} onChange={e=>setReason(e.target.value)} placeholder="Customer request or case number"/></label>
      <button className="button button-primary" disabled={busy||reason.trim().length<8} type="button" onClick={()=>{if(window.confirm("Enter this customer's workspace? Editing and publishing use their plan and credits. Close other ZoeBuild tabs first."))void command("enter");}}>Enter customer workspace</button>
      <div className="list-row"><div><strong>Send an imported draft</strong><span>Only untouched, unpublished source-only ZIP imports owned by you are eligible. The original stays in your account. Live infrastructure is never copied.</span></div></div>
      <label>Your source project ID <input value={sourceProject} onChange={e=>setSourceProject(e.target.value)} placeholder="Project ID"/></label>
      <button className="button button-secondary" type="button" disabled={busy||reason.trim().length<8||!sourceProject.trim()} onClick={()=>{if(window.confirm("Copy this unpublished draft to the selected customer? The original will remain in your account."))void command("transfer");}}>Copy draft to customer</button>
    </div>}
    {message&&<p role="status">{message}</p>}
  </Panel>;
}
