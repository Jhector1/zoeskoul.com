import { chromium, expect } from "@playwright/test";
const browser = await chromium.launch({ executablePath: process.env.ZOEMAIL_CHROMIUM });
try {
  for (const width of [1360, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 840 } });
    page.setDefaultTimeout(12000);
    const failures = [];
    page.on("pageerror", (e) => failures.push(e.message));
    const url = "http://mail.localhost:3006";
    const button = (name) => page.getByRole("button", { name, exact: true });
    const fits = async () =>
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === url ? route.continue() : route.abort(),
    );
    const result = page.waitForResponse((r) => r.url() === url + "/api/mail", { timeout: 45000 });
    await page.goto(url, { timeout: 60000 });
    expect((await result).status()).toBe(401);
    await expect(button("Continue with Zoe Accounts")).toBeVisible();
    await fits();
    // After verifying the real anonymous boundary, isolate the views from the transport.
    const box = {
      id: "a",
      email: "inbox@example.org",
      permissions: ["mail.read", "mail.send", "mail.sync", "mail.manage"],
      folders: [{ path: "INBOX" }, { path: "Trash", special: "\\Trash" }],
      health: "partial",
      imap: "mail.example.org",
      smtp: "mail.example.org",
      port: 465,
    };
    const letter = {
      id: "b",
      boxId: "a",
      path: "INBOX",
      seen: true,
      sender: "visitor@example.org",
      recipients: box.email,
      cc: "",
      replyTo: "",
      subject: "Product inquiry",
      body: "Hello there <img src='https://tracker.invalid/x'>",
      date: new Date(),
      attachments: [],
    };
    let connected = false,
      expired = false;
    await page.route(url + "/api/mail", async (route) => {
      const { action } = route.request().postDataJSON();
      if (expired) return route.fulfill({ status: 401, json: { error: "MAIL_SESSION_EXPIRED" } });
      if (action === "connect") connected = true;
      const responses = {
        profile: box,
        connect: box,
        read: letter,
        list: {
          boxes: connected ? [box] : [],
          canConnect: true,
          letters: connected ? [letter] : [],
          actions: [],
          more: false,
        },
      };
      if (!Object.hasOwn(responses, action)) return route.abort();
      return route.fulfill({ json: { stamp: "fixture", result: responses[action] } });
    });
    await page.reload();
    await button("Connect your first mailbox").click();
    await page.getByRole("combobox",{name:"Provider",exact:true}).selectOption("google");
    await expect(page.getByLabel("Mailbox password")).toHaveCount(0);
    await page.getByRole("combobox",{name:"Provider",exact:true}).selectOption("network-solutions");
    if(process.env.ZOEMAIL_SCREENSHOTS)await page.screenshot({path:process.env.ZOEMAIL_SCREENSHOTS+"/connect-"+width+".png"});
    await page.getByLabel("Business email").fill(box.email);
    await page.getByLabel("Mailbox password").fill("ui-fixture");
    await button("Verify and connect").click();
    await page.getByText("Product inquiry").first().click();
    await expect(page.locator("pre")).toContainText("Hello there");
    await expect(page.locator("article img")).toHaveCount(0);
    await fits();
    await button("Reply all").click();
    await expect(page.getByLabel("To", { exact: true })).toHaveValue(letter.sender);
    await button("Close").click();
    await button("Back").click();
    if (width === 390) await button("Email navigation").click();
    await button("Connections").click();
    await expect(page.getByText(/Partial sync/)).toBeVisible();
    expired = true;
    await button("Sync now").click();
    await expect(button("Continue with Zoe Accounts")).toBeVisible();
    expect(failures).toEqual([]);
    console.log("PASS", width, "anonymous API, connect, read, reply all, connections, expiry");
    await page.close();
  }
} finally {
  await browser.close();
}
