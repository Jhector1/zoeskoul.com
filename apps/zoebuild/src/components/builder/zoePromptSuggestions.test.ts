import {expect,it} from "vitest";
import {promptSuggestions} from "./zoePromptSuggestions";

it("offers stable local suggestions for each surface and preserves typed characters",()=>{
  expect(promptSuggestions("",true)).toHaveLength(3);
  expect(promptSuggestions("",false)).not.toEqual(promptSuggestions("",true));
  expect(promptSuggestions("add",false)).toEqual([
    "add a contact form with clear validation messages.",
    "add a frequently asked questions section.",
  ]);
  expect(promptSuggestions("add",true)).toEqual([]);
  for(const value of ["a","add\n","private draft","x".repeat(123),...promptSuggestions("",false)])
    expect(promptSuggestions(value,false)).toEqual([]);
});
