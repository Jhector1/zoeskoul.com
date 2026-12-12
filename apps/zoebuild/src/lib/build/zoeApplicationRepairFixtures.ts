import type { BrowserFunctionalChecks } from "@zoeskoul/build-executor-contracts";

export const applicationRepairs: ReadonlyArray<{
  name:string; path:string; source:string; route:string; plan:BrowserFunctionalChecks;
}> = [
  {
    name:"Architecture studio", path:"src/routes/projects.$slug.tsx", route:"/projects/atrium",
    source:`import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
export const Route = createFileRoute("/projects/$slug")({component: Project});
function Project() {
  const {slug} = Route.useParams();
  const [confirmed, setConfirmed] = useState(false);
  return <main><h1>{slug}</h1><form onSubmit={event => {event.preventDefault();setConfirmed(true);}}>
    <label>Email<input type="email" required /></label><button>Request a consultation</button>
  </form>{confirmed && <p>Request received</p>}</main>;
}`,
    plan:[{op:"navigate",path:"/projects/atrium"},{op:"fill",label:"Email",value:"visitor@example.test"},
      {op:"click",role:"button",name:"Request a consultation"},{op:"assert-text",text:"Request received"}],
  }, {
    name:"Restaurant", path:"src/routes/menu.tsx", route:"/menu",
    source:`import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
export const Route = createFileRoute("/menu")({component: Menu});
function Menu() {
  const [dinner,showDinner]=useState(false);
  const [reserved,reserve]=useState(false);
  return <main><button onClick={()=>showDinner(true)}>Dinner menu</button>
    {dinner && <p>Mushroom risotto</p>}
    <form onSubmit={event=>{event.preventDefault();reserve(true);}}>
      <label>Party size<input type="number" min="1" max="8" required /></label><button>Reserve</button>
    </form>{reserved && <p>Reservation received</p>}</main>;
}`,
    plan:[{op:"navigate",path:"/menu"},{op:"click",role:"button",name:"Dinner menu"},{op:"assert-text",text:"Mushroom risotto"},
      {op:"fill",label:"Party size",value:"2"},{op:"click",role:"button",name:"Reserve"},{op:"assert-text",text:"Reservation received"}],
  }, {
    name:"Dashboard", path:"src/routes/tasks.tsx", route:"/tasks",
    source:`import { createFileRoute } from "@tanstack/react-router";
import { useEffect,useState } from "react";
export const Route = createFileRoute("/tasks")({component: Tasks});
function Tasks() {
  const [tasks,setTasks]=useState<string[]>([]);
  const [name,setName]=useState("");
  const [selected,select]=useState<number|null>(null);
  useEffect(()=>{try{setTasks(JSON.parse(localStorage.getItem("tasks") ?? "[]"));}catch{}},[]);
  const save=(next:string[])=>{setTasks(next);try{localStorage.setItem("tasks",JSON.stringify(next));}catch{}};
  return <main><form onSubmit={event=>{event.preventDefault();save(selected===null?[...tasks,name]:tasks.map((task,i)=>i===selected?name:task));setName("");select(null);}}>
    <label>Task<input value={name} required onChange={event=>setName(event.target.value)} /></label><button>Save task</button></form>
    <ul>{tasks.map((task,i)=><li key={i}><span>{task}</span><button onClick={()=>{setName(task);select(i);}}>Edit</button><button onClick={()=>save(tasks.filter((_,index)=>index!==i))}>Delete</button></li>)}</ul></main>;
}`,
    plan:[{op:"navigate",path:"/tasks"},{op:"fill",label:"Task",value:"Publish notes"},
      {op:"click",role:"button",name:"Save task"},{op:"assert-text",text:"Publish notes"}],
  }, {
    name:"Store", path:"src/routes/shop.tsx", route:"/shop",
    source:`import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
export const Route = createFileRoute("/shop")({component: Shop});
function Shop() {
  const [cart,setCart]=useState(0);
  const [saved,save]=useState(false);
  return <main><h1>Studio bag</h1><button onClick={()=>setCart(cart+1)}>Add to cart</button>
    <button onClick={()=>save(!saved)}>Toggle wishlist</button><p>{cart} items</p>{saved && <p>Saved to wishlist</p>}</main>;
}`,
    plan:[{op:"navigate",path:"/shop"},{op:"click",role:"button",name:"Add to cart"},{op:"assert-text",text:"1 items"},
      {op:"click",role:"button",name:"Toggle wishlist"},{op:"assert-text",text:"Saved to wishlist"}],
  },
];
