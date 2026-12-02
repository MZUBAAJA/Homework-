import { FleetClient, KeyPool } from "@openstudy/token-fleet";
import { HomeworkSolver } from "@openstudy/solver";
import { detectPlatformFromUrl, runUrlHomeworkJob } from "./index.js";
import { PlaywrightPlatformBridge } from "./playwrightBridge.js";

async function main() {
  const targetUrl = process.argv[2];
  if (!targetUrl) {
    console.log("Usage: npm --workspace=@openstudy/worker start -- <homeworkUrl>");
    console.log("Worker module ready. Waiting for jobs when invoked programmatically.");
    return;
  }

  const pool = new KeyPool();
  if (process.env.NVIDIA_API_KEYS) pool.importFromText("nvidia", process.env.NVIDIA_API_KEYS);
  if (process.env.GEMINI_API_KEYS) pool.importFromText("gemini", process.env.GEMINI_API_KEYS);
  if (process.env.GROQ_API_KEYS) pool.importFromText("groq", process.env.GROQ_API_KEYS);
  if (process.env.OPENAI_API_KEYS) pool.importFromText("openai", process.env.OPENAI_API_KEYS);

  const fleet = new FleetClient(pool);
  const solver = new HomeworkSolver(fleet);
  const bridge = new PlaywrightPlatformBridge();

  try {
    await bridge.launch(process.env.HEADLESS !== "false");
    await bridge.navigate(targetUrl);
    const questions = await bridge.extractQuestions();
    const platform = detectPlatformFromUrl(targetUrl) ?? "maths";

    await runUrlHomeworkJob(
      {
        jobId: `cli-${Date.now().toString(36)}`,
        homeworkUrl: targetUrl,
        platform,
        pacingMode: "interval",
        targetDurationMinutes: 10,
        questions
      },
      {
        solver,
        browser: bridge,
        onProgress: (ev) => console.log(`[${ev.stage}] ${ev.detail}`)
      }
    );
  } finally {
    await bridge.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
