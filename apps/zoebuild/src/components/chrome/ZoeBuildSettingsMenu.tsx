"use client";
import {SettingsMenuChrome} from "@zoeskoul/platform-ui";
import {useAppPreferences} from "@zoeskoul/preferences/react";
import {ZoeBuildLocaleSwitcher} from "./ZoeBuildLocaleSwitcher";
const labels: Record<string,Record<string,string>>={
 en:{settings:"Settings",settingsSubtitle:"Appearance and language",theme:"Theme",themeHint:"Light / Dark",fontSize:"Font size",fontSizeHint:"Adjust text scale",fontSmall:"A−",fontNormal:"A",fontLarge:"A+",fontExtraLarge:"A++",language:"Language",close:"Close",openSettings:"Open settings"},
 fr:{settings:"Paramètres",settingsSubtitle:"Apparence et langue",theme:"Thème",themeHint:"Clair / Sombre",fontSize:"Taille du texte",fontSizeHint:"Ajuster la taille du texte",fontSmall:"A−",fontNormal:"A",fontLarge:"A+",fontExtraLarge:"A++",language:"Langue",close:"Fermer",openSettings:"Ouvrir les paramètres"},
 ht:{settings:"Paramèt",settingsSubtitle:"Aparans ak lang",theme:"Tèm",themeHint:"Klè / Fonse",fontSize:"Gwosè tèks",fontSizeHint:"Ajiste gwosè tèks la",fontSmall:"A−",fontNormal:"A",fontLarge:"A+",fontExtraLarge:"A++",language:"Lang",close:"Fèmen",openSettings:"Louvri paramèt yo"}
};
export function ZoeBuildSettingsMenu(){
 const {preferences}=useAppPreferences();const copy=labels[preferences.locale]??labels.en!;
 return <SettingsMenuChrome compact t={key=>copy[key]??labels.en![key]??key} localeControl={<ZoeBuildLocaleSwitcher compact/>}/>;
}
