"use client";
import type {mediaCreditReservationGuide} from "@/lib/build/mediaCreditReservationGuide";
import {formatCustomerCredits} from "./customerCreditDisplay";
export type MediaCreditGuide=NonNullable<ReturnType<typeof mediaCreditReservationGuide>>;

export default function MediaCreditReservationGuide({guide,locale}:{guide:MediaCreditGuide;locale:string}){
  const credit=(units:string)=>formatCustomerCredits(units,locale);
  return <details className="border-t border-current/10 pt-1 text-xs" aria-label="Media credit estimates">
    <summary className="cursor-pointer font-normal">Image and video credit estimates</summary>
    <div className="mt-2 space-y-2">
      <p className="opacity-75">Credits required to start one generation. Final usage is measured separately. These estimates do not grant access or guarantee provider availability.</p>
      <table className="w-full text-left tabular-nums"><caption className="text-left font-medium">Images</caption><thead className="opacity-70"><tr><th scope="col" className="font-normal">Quality</th><th scope="col" className="text-right font-normal">New</th><th scope="col" className="text-right font-normal">Reference</th></tr></thead><tbody>
        {guide.images.map(row=><tr key={row.quality} className="border-t border-current/10"><th scope="row" className="py-1 font-normal capitalize">{row.quality}</th><td className="text-right">{credit(row.newUnits)}</td><td className="text-right">{credit(row.referenceUnits)}</td></tr>)}
      </tbody></table>
      <table className="w-full text-left tabular-nums"><caption className="text-left font-medium">Videos</caption><thead className="opacity-70"><tr><th scope="col" className="font-normal">Duration / quality</th><th scope="col" className="text-right font-normal">New</th><th scope="col" className="text-right font-normal">Reference</th></tr></thead><tbody>
        {guide.videos.map(row=><tr key={`${row.durationSeconds}:${row.resolution}`} className="border-t border-current/10"><th scope="row" className="py-1 font-normal">{row.durationSeconds}s / {row.resolution}</th><td className="text-right">{credit(row.newUnits)}</td><td className="text-right">{credit(row.referenceUnits)}</td></tr>)}
      </tbody></table>
      <p className="opacity-75">Application generation and editing depend on the work required. Manual file management and publishing do not consume AI credits.</p>
    </div>
  </details>;
}
