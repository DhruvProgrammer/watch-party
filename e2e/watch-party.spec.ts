import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import AxeBuilder from "@axe-core/playwright";
import { devices, expect, test, type Page } from "@playwright/test";

let fixtureServer: Server;
let videoUrl = "";
let subsVideoUrl = "";
let multiVideoUrl = "";

test.beforeAll(async () => {
  const fixtures = new Map<string, Buffer>([
    ["/sample.webm", readFileSync(new URL("./fixtures/sample.webm", import.meta.url))],
    ["/sample-subs.webm", readFileSync(new URL("./fixtures/sample-subs.webm", import.meta.url))],
    ["/sample-multi.webm", readFileSync(new URL("./fixtures/sample-multi.webm", import.meta.url))],
  ]);
  fixtureServer = createServer((req, res) => {
    const file = fixtures.get((req.url ?? "").split("?")[0] ?? "");
    if (!file) {
      res.writeHead(404);
      res.end();
      return;
    }
    const range = req.headers.range;
    if (range) {
      const match = /bytes=(\d*)-(\d*)/.exec(range);
      const start = match?.[1] ? Number(match[1]) : 0;
      const end = match?.[2] ? Number(match[2]) : file.length - 1;
      res.writeHead(206, {
        "Content-Type": "video/webm",
        "Content-Range": `bytes ${start}-${end}/${file.length}`,
        "Accept-Ranges": "bytes",
        "Content-Length": end - start + 1,
      });
      res.end(file.subarray(start, end + 1));
      return;
    }
    res.writeHead(200, {
      "Content-Type": "video/webm",
      "Accept-Ranges": "bytes",
      "Content-Length": file.length,
    });
    res.end(file);
  });
  await new Promise<void>((resolve) => fixtureServer.listen(0, "127.0.0.1", resolve));
  const address = fixtureServer.address();
  const port = typeof address === "object" && address ? address.port : 0;
  videoUrl = `http://127.0.0.1:${port}/sample.webm`;
  subsVideoUrl = `http://127.0.0.1:${port}/sample-subs.webm`;
  multiVideoUrl = `http://127.0.0.1:${port}/sample-multi.webm`;
});

test.afterAll(() => {
  fixtureServer?.close();
});

async function createRoom(page: Page, name: string): Promise<string> {
  await page.goto("/");
  await page.getByLabel("Your name").fill(name);
  await page.getByRole("button", { name: "Create a room" }).click();
  await expect(page).toHaveURL(/\/r\/[a-z0-9]{12}/);
  return new URL(page.url()).pathname.split("/").pop()!;
}

async function enterRoom(page: Page, roomId: string, name: string): Promise<void> {
  await page.goto(`/r/${roomId}`);
  const nameField = page.getByLabel("Display name");
  if (await nameField.isVisible().catch(() => false)) {
    await nameField.fill(name);
    await page.getByRole("button", { name: "Enter room" }).click();
  }
  await expect(page.locator(".room-header")).toBeVisible();
}

async function loadVideo(page: Page): Promise<void> {
  await page.getByLabel("Direct video link").fill(videoUrl);
  await page.getByRole("button", { name: "Load", exact: true }).click();
  const video = page.locator("video.player-video");
  await expect(video).toBeVisible();
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState))
    .toBeGreaterThanOrEqual(1);
}

async function currentTime(page: Page): Promise<number> {
  return page.locator("video.player-video").evaluate((element: HTMLVideoElement) => element.currentTime);
}

test("create a room and land in it", async ({ page }) => {
  const roomId = await createRoom(page, "Riya");
  await expect(page.getByText("Paste something to watch")).toBeVisible();
  await expect(page.locator(".room-code")).toHaveText(roomId);
});

test("home and room have no serious accessibility violations", async ({ page }) => {
  await page.goto("/");
  const home = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(home.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical")).toEqual([]);

  await createRoom(page, "Axe");
  const room = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(room.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical")).toEqual([]);
});

test("two browsers stay in sync, and a pause pauses both", async ({ browser }) => {
  const aliceContext = await browser.newContext();
  const bobContext = await browser.newContext();
  const alice = await aliceContext.newPage();
  const bob = await bobContext.newPage();

  const roomId = await createRoom(alice, "Alice");
  await enterRoom(bob, roomId, "Bob");
  await expect(bob.getByText("Alice", { exact: false }).first()).toBeVisible();

  await loadVideo(alice);
  await expect(bob.locator("video.player-video")).toBeVisible();
  await expect
    .poll(() => bob.locator("video.player-video").evaluate((element: HTMLVideoElement) => element.readyState))
    .toBeGreaterThanOrEqual(1);

  await alice.getByRole("button", { name: "Play for everyone" }).click();
  const gesture = bob.getByRole("button", { name: "Tap to join playback" });
  if (await gesture.isVisible().catch(() => false)) await gesture.click();

  await alice.waitForTimeout(3500);
  const [timeA, timeB] = await Promise.all([currentTime(alice), currentTime(bob)]);
  expect(timeA).toBeGreaterThan(0.5);
  expect(timeB).toBeGreaterThan(0.5);
  expect(Math.abs(timeA - timeB)).toBeLessThan(1);

  // Controls auto-hide while playing; a pointer move is what reveals them.
  await bob.locator(".player-shell").hover();
  await bob.getByRole("button", { name: "Pause for everyone" }).click();
  await alice.waitForTimeout(1000);
  expect(await alice.locator("video.player-video").evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
  expect(await bob.locator("video.player-video").evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);

  await aliceContext.close();
  await bobContext.close();
});

test("chat reaches the other browser", async ({ browser }) => {
  const first = await browser.newContext();
  const second = await browser.newContext();
  const alice = await first.newPage();
  const bob = await second.newPage();
  const roomId = await createRoom(alice, "Alice");
  await enterRoom(bob, roomId, "Bob");

  await alice.getByRole("textbox", { name: "Message" }).fill("popcorn ready?");
  await alice.getByRole("button", { name: "Send message" }).click();

  await expect(bob.getByText("popcorn ready?")).toBeVisible();
  await first.close();
  await second.close();
});

test("a late joiner lands near the current position", async ({ browser }) => {
  const first = await browser.newContext();
  const second = await browser.newContext();
  const third = await browser.newContext();
  const alice = await first.newPage();
  const bob = await second.newPage();
  const carol = await third.newPage();

  const roomId = await createRoom(alice, "Alice");
  await enterRoom(bob, roomId, "Bob");
  await loadVideo(alice);
  await expect(bob.locator("video.player-video")).toBeVisible();
  await alice.getByRole("button", { name: "Play for everyone" }).click();
  await alice.waitForTimeout(3000);

  await enterRoom(carol, roomId, "Carol");
  await expect(carol.locator("video.player-video")).toBeVisible();
  await expect
    .poll(() => carol.locator("video.player-video").evaluate((element: HTMLVideoElement) => element.readyState))
    .toBeGreaterThanOrEqual(1);
  const gesture = carol.getByRole("button", { name: "Tap to join playback" });
  if (await gesture.isVisible().catch(() => false)) await gesture.click();
  await carol.waitForTimeout(1200);

  const [aliceTime, carolTime] = await Promise.all([currentTime(alice), currentTime(carol)]);
  expect(carolTime).toBeGreaterThan(0.5);
  expect(Math.abs(aliceTime - carolTime)).toBeLessThan(1.5);

  await first.close();
  await second.close();
  await third.close();
});

test("chat markup stays inert text", async ({ browser }) => {
  const first = await browser.newContext();
  const second = await browser.newContext();
  const alice = await first.newPage();
  const bob = await second.newPage();
  const roomId = await createRoom(alice, "Alice");
  await enterRoom(bob, roomId, "Bob");

  const payload = '<img src=x onerror="window.__xss=1">';
  await alice.getByRole("textbox", { name: "Message" }).fill(payload);
  await alice.getByRole("button", { name: "Send message" }).click();

  await expect(bob.locator(".chat-text").last()).toHaveText(payload);
  expect(await bob.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  expect(await bob.locator(".chat-list img").count()).toBe(0);

  await first.close();
  await second.close();
});

test("mic and camera media reach the other browser", async ({ playwright }) => {
  // Own browser process: the shared headless browser accumulates media state
  // across tests and intermittently breaks WebRTC in combination.
  const browser = await playwright.chromium.launch({
    args: [
      "--autoplay-policy=no-user-gesture-required",
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
    ],
  });
  try {
    const first = await browser.newContext();
    const second = await browser.newContext();
    const alice = await first.newPage();
    const bob = await second.newPage();
    const roomId = await createRoom(alice, "Alice");
    await enterRoom(bob, roomId, "Bob");

    for (const page of [alice, bob]) {
      await page.getByRole("button", { name: "Mic off" }).click();
      await page.getByRole("button", { name: "Camera off" }).click();
    }

    const remoteVideo = bob.locator('.tile[data-self="false"] video');
    await expect(remoteVideo).toBeVisible({ timeout: 15_000 });
    try {
      await expect
        .poll(() => remoteVideo.evaluate((element: HTMLVideoElement) => element.videoWidth), { timeout: 30_000 })
        .toBeGreaterThan(0);
    } catch (error) {
      const diagnostics = await bob.evaluate(() => {
        const video = document.querySelector('.tile[data-self="false"] video') as HTMLVideoElement | null;
        const stream = (video?.srcObject as MediaStream | null) ?? null;
        return {
          paused: video?.paused,
          readyState: video?.readyState,
          networkState: video?.networkState,
          width: video?.videoWidth,
          tracks: stream?.getTracks().map((track) => ({
            kind: track.kind,
            readyState: track.readyState,
            muted: track.muted,
            enabled: track.enabled,
          })),
        };
      });
      console.log("media diagnostics", JSON.stringify(diagnostics));
      throw error;
    }

    const remoteAudio = bob.locator("audio.remote-audio");
    await expect(remoteAudio).toHaveCount(1, { timeout: 30_000 });
    await expect
      .poll(() =>
        remoteAudio.evaluate(
          (element: HTMLAudioElement) => (element.srcObject as MediaStream | null)?.getAudioTracks().length ?? 0,
        ),
      )
      .toBeGreaterThan(0);
  } finally {
    await browser.close();
  }
});

test("local subtitles load for one user and are not synced", async ({ browser }) => {
  const first = await browser.newContext();
  const second = await browser.newContext();
  const alice = await first.newPage();
  const bob = await second.newPage();
  const roomId = await createRoom(alice, "Alice");
  await enterRoom(bob, roomId, "Bob");
  await loadVideo(alice);
  await expect(bob.locator("video.player-video")).toBeVisible();

  const srt = "1\n00:00:01,000 --> 00:00:05,000\nHello subtitle\n";
  await alice
    .locator('input[type="file"][accept*=".srt"]')
    .first()
    .setInputFiles({ name: "subs.srt", mimeType: "application/x-subrip", buffer: Buffer.from(srt) });

  const video = alice.locator("video.player-video");
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.textTracks.length)).toBeGreaterThan(0);
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.textTracks[0]?.cues?.length ?? 0))
    .toBeGreaterThan(0);
  expect(await video.evaluate((element: HTMLVideoElement) => element.textTracks[0]?.mode)).toBe("showing");
  expect(
    await bob.locator("video.player-video").evaluate((element: HTMLVideoElement) => element.textTracks.length),
  ).toBe(0);

  await first.close();
  await second.close();
});

test("embedded subtitles extract from the video and show only for the requester", async ({ browser }) => {
  const first = await browser.newContext();
  const second = await browser.newContext();
  const alice = await first.newPage();
  const bob = await second.newPage();
  const roomId = await createRoom(alice, "Alice");
  await enterRoom(bob, roomId, "Bob");

  await alice.getByLabel("Direct video link").fill(subsVideoUrl);
  await alice.getByRole("button", { name: "Load", exact: true }).click();
  await expect(alice.locator("video.player-video")).toBeVisible();

  await alice.getByRole("button", { name: "Settings" }).click();
  await expect(alice.getByText("Embedded tracks")).toBeVisible({ timeout: 20_000 });
  const extract = alice.getByRole("button", { name: "Extract" }).first();
  if (await extract.isVisible().catch(() => false)) await extract.click();
  await expect(alice.getByRole("button", { name: "Show" }).first()).toBeVisible({ timeout: 40_000 });
  await alice.getByRole("button", { name: "Show" }).first().click();
  await alice.keyboard.press("Escape");

  await expect
    .poll(() =>
      alice
        .locator("video.player-video")
        .evaluate((element: HTMLVideoElement) => element.textTracks[0]?.cues?.length ?? 0),
    )
    .toBeGreaterThan(0);
  expect(
    await bob.locator("video.player-video").evaluate((element: HTMLVideoElement) => element.textTracks.length),
  ).toBe(0);

  await first.close();
  await second.close();
});

test("audio language switches the room to an extracted track", async ({ browser }) => {
  const first = await browser.newContext();
  const second = await browser.newContext();
  const alice = await first.newPage();
  const bob = await second.newPage();
  const roomId = await createRoom(alice, "Alice");
  await enterRoom(bob, roomId, "Bob");

  await alice.getByLabel("Direct video link").fill(multiVideoUrl);
  await alice.getByRole("button", { name: "Load", exact: true }).click();
  await expect(alice.locator("video.player-video")).toBeVisible();
  await alice.getByRole("button", { name: "Play for everyone" }).click();

  await alice.getByRole("button", { name: "Settings" }).click();
  await expect(alice.getByText("Audio language")).toBeVisible({ timeout: 20_000 });
  await alice.getByRole("button", { name: "Set for everyone" }).nth(1).click();
  await expect(alice.locator('[role="progressbar"]')).toBeVisible();
  await alice.keyboard.press("Escape");

  const alternate = alice.locator("audio.alternate-audio");
  await expect
    .poll(() => alternate.evaluate((element: HTMLAudioElement) => element.src.includes("/api/audio/")), {
      timeout: 40_000,
    })
    .toBe(true);
  await expect(alice.locator('[role="progressbar"]')).toHaveCount(0);
  await expect
    .poll(
      () =>
        alice.evaluate(() => {
          const video = document.querySelector("video.player-video") as HTMLVideoElement | null;
          const audio = document.querySelector("audio.alternate-audio") as HTMLAudioElement | null;
          if (!video || !audio) return 99;
          return Math.abs(audio.currentTime - video.currentTime);
        }),
      { timeout: 20_000 },
    )
    .toBeLessThan(1.5);
  expect(
    await alice.locator("video.player-video").evaluate((element: HTMLVideoElement) => element.muted),
  ).toBe(true);

  await first.close();
  await second.close();
});

test("rejects a javascript: link and keeps the room usable", async ({ page }) => {
  await createRoom(page, "Sec");
  await page.getByLabel("Direct video link").fill("javascript:alert(1)");
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await expect(page.locator(".form-error")).toContainText(/http/i);
  await expect(page.getByText("Paste something to watch")).toBeVisible();
});

test("mobile portrait has no horizontal overflow and 48px touch targets", async ({ browser }) => {
  const context = await browser.newContext({ ...devices["iPhone 13"] });
  const page = await context.newPage();
  await createRoom(page, "Mobile");
  await loadVideo(page);

  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);

  const heights = await page
    .locator(".stage-actions .btn")
    .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().height));
  expect(heights.length).toBeGreaterThan(0);
  for (const height of heights) expect(height).toBeGreaterThanOrEqual(48);

  // Rotate: the same video element must survive, with no horizontal overflow.
  const videoHandle = await page.locator("video.player-video").elementHandle();
  await page.setViewportSize({ width: 844, height: 390 });
  expect(await videoHandle!.evaluate((element) => element.isConnected)).toBe(true);
  const landscape = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(landscape.scrollWidth).toBeLessThanOrEqual(landscape.innerWidth + 1);

  // iPhone gets the fake fullscreen; talk controls must remain reachable there.
  await page.getByRole("button", { name: "Toggle fullscreen" }).click();
  await expect(page.getByRole("button", { name: "Unmute microphone" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Turn camera on" })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("dialog", { name: "Room settings" })).toBeVisible();
  await expect(page.locator(".table-scroll .data-table")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Room settings" })).toBeHidden();

  // Narrowest supported width: no overflow, and the video stays taller than its controls.
  await page.setViewportSize({ width: 320, height: 640 });
  const narrow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(narrow.scrollWidth).toBeLessThanOrEqual(narrow.innerWidth + 1);
  const stage = await page.locator(".player-stage").boundingBox();
  const controls = await page.locator(".player-controls").boundingBox();
  expect(stage).not.toBeNull();
  expect(controls).not.toBeNull();
  expect(controls!.height).toBeLessThanOrEqual(stage!.height);

  await context.close();
});
