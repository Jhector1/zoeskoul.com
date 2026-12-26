/** Editorial prompt starters. No network, conversation history or metering. */
const editor = [
  "Improve the mobile layout without changing the desktop design.",
  "Add a contact form with clear validation messages.",
  "Check the page for accessibility issues and suggest fixes.",
  "Make the navigation easier to use on small screens.",
  "Add a frequently asked questions section.",
  "Update the homepage headline and call to action.",
];
const home = [
  "Build a portfolio with a project gallery and contact form.",
  "Create a landing page for my business with pricing and FAQs.",
  "Design a restaurant website with a menu and opening hours.",
];
export function promptSuggestions(value:string,isHome:boolean){
  if(value.length>120||/[\r\n]/.test(value))return [];
  const prefix=value.toLowerCase();
  const choices=isHome?home:editor;
  if(!value)return choices.slice(0,3);
  if(prefix.trim().length<2||prefix.trimStart()!==prefix)return [];
  return choices.filter(choice=>choice.length>prefix.length&&choice.toLowerCase().startsWith(prefix))
    .slice(0,3).map(choice=>value+choice.slice(value.length));
}
