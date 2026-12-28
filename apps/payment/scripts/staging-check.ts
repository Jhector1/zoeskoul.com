import { checkAccounts, checkPayment } from "../src/staging";
try {
  const [service, id] = process.argv.slice(2);
  if (service === "accounts") console.log("Accounts staging database identity", checkAccounts(process.env));
  else if (service === "payment" && id) {
    checkPayment(process.env, id);
    console.log("Payment staging configuration accepted");
  } else throw Error();
} catch {
  console.error("Staging check refused");
  process.exitCode = 1;
}
