# Running and demonstrating UniNest

This guide starts the whole application on one laptop. It covers the real local model and the mock AI
service, which is useful when the CPU is too hot. It ends with a demonstration checklist.

```
Browser ─▶ React (Vite, :5173) ─▶ Laravel API (:8000) ─▶ AI service (FastAPI, :8001) ─▶ llama-server (Qwen, :8091)
                                   └─ queue worker (indexing + questions run here, in the background)
```

## 1. First-time setup

```bash
cd ai-service && uv sync                                    # Python deps (CPU-only PyTorch, ~1.3 GB .venv)
cd backend && composer install && cp .env.example .env && php artisan key:generate
cd backend && touch database/database.sqlite && php artisan migrate && php artisan db:seed --class=CatalogSeeder
cd frontend && npm install
```

The MiniLM embedding model (~90 MB) is downloaded on the first indexing. After that it loads offline.

The fine-tuned model goes in `models/finetuned/` and llama.cpp goes in `tools/llama.cpp/b11960/`. Both
are git-ignored; the base model's sources and checksums are in `docs/llm-benchmark.md`.

Point Laravel at the real AI service: in `backend/.env` set `UNINEST_AI_URL=http://127.0.0.1:8001`. The
`.env.example` default, `http://127.0.0.1:8011`, is the mock.

## 2. Start everything (five terminals, from the repo root)

Start the model first and check the CPU temperature (`sensors | grep Package`). On this laptop the CPU
reaches 90–95 °C while it answers. Two threads keep it just below the 95 °C abort limit used elsewhere in
the project.

```bash
# 1. Local LLM (fine-tuned Qwen2.5-1.5B, CPU, 2 threads)
LD_LIBRARY_PATH=tools/llama.cpp/b11960 ./tools/llama.cpp/b11960/llama-server \
  -m models/finetuned/UniNest-Qwen2.5-1.5B-Q4_K_M.gguf -c 2048 -t 2 -np 1 --host 127.0.0.1 --port 8091

# 2. AI service: exactly ONE process (no --workers)
cd ai-service && AI_LLM_URL=http://127.0.0.1:8091 AI_LLM_TIMEOUT_S=120 uv run uvicorn app.main:app --host 127.0.0.1 --port 8001

# 3. Laravel API: always through serve.sh (20 MB uploads)
backend/serve.sh

# 4. Queue worker: both queues and --timeout=330 (see backend/README.md)
cd backend && php artisan queue:work --queue=default,questions --timeout=330

# 5. Frontend
cd frontend && npm run dev
```

Open **http://localhost:5173** (not `127.0.0.1`: the login cookies are tied to `localhost`).

Check that everything is connected:

```bash
curl -s http://localhost:8000/api/health
# {"status":"ok","service":"uninest-backend","database":"ok","ai_service":"ok"}
```

**Without the real model** (CPU too hot, or for UI work), replace terminals 1 and 2 with the mock:
`cd ai-service && uv run python ../scripts/rag_mock_server.py`. Then set `UNINEST_AI_URL=http://127.0.0.1:8011`
and restart terminals 3 and 4. The mock's answers are fake: it quotes the best passage. Never present them
as AI answers.

After changing `backend/.env`, restart the Laravel server and the queue worker.

## 3. Using UniNest (student guide)

The top bar has **Home, Library, Exam Studio and Discuss**. On the right:
- the **EN | বাং** language switch: the whole interface in English or Bangla, with Bangla digits; the
  choice is remembered in this browser;
- the **theme** button: system → light → dark;
- the **notification bell**;
- your **account menu**: Profile, My uploads, My exams and Log out.

**Forgot your password?** on the login page emails a reset link that works for 60 minutes. In local
development the link is written to `backend/storage/logs/laravel.log` instead of being emailed.

1. **Home (dashboard).** A greeting, your numbers (materials shared, exams taken, average score,
   questions asked), *Continue studying* (materials to open), *Trending discussions*, a 12-week **study
   activity** calendar and *Exams to try*.
2. **Library.** Every shared material, organised by course (left), then by section (pills) and material
   type (tabs), shown as a table with search. **Read** opens the **reader**:
   - **Toolbar:** previous/next, a page number box, zoom (fit width, fit page, 50–200 %), the page
     thumbnails panel, **Find** (search every page, with highlighted snippets), download and full screen.
   - **Select text** with the mouse: a small toolbar appears above it with *Explain*, *How to solve*,
     *Key terms*, *Ask…* and *Copy*.
   - **Study assistant** (right panel, chat style): page buttons (*Notes on page N*, *Explain page N*), your
     own questions, and a *History* tab. Answers come only from that material and cite its pages; **Go to
     page N** jumps there. Answers need the AI service and model, and come back in English. If no passage
     supports an answer, the assistant says *"I don't know based on the provided documents."* and shows
     the passages it found.
3. **Exam Studio.** A problem-set list (status ✓, title, format, questions, time, taken), quick-start
   tiles and your progress ring:
   - **Create:** MCQ only, CQ (written) only, or both; a time limit; public (anyone, with a leaderboard)
     or private (only you). MCQ questions need options and the correct answer; CQ questions can have a
     model answer. Each question can have marks and an explanation. An outline on the right shows the
     questions and total marks. AI-generated exams are shown as *coming soon*.
   - **Exam page:** an *Overview* (rules, start) tab and a *Leaderboard* tab.
   - **Take:** a split screen with the question on the left and your answer on the right, a question
     rail and the timer in the top bar. You get one attempt; answers save automatically, the timer keeps
     running if you leave, and the exam submits itself when time is up (the server enforces the deadline).
   - **Review:** a score ring and one expandable row per question. MCQ answers are marked at once, with
     the correct option and explanation. Written answers show the model answer and wait for AI marking.
   - **Leaderboard:** the highest score ranks first; on equal scores, the faster student ranks first.
     The author gets a notification when someone finishes their exam.
4. **Discuss.** A forum with sort and course filters on the left, compact topic rows (votes, excerpt, reply
   count), threaded comments and notifications for replies.
5. **Profile** (account menu). Your study numbers, activity calendar and recent exam results.
6. **My uploads** (account menu). Upload a PDF (max 20 MB) with a course, section, topic and type, as
   **Shared** or **Private**. The status goes *Waiting → Indexing → Ready*. Only the uploader can re-index
   or delete a material.

## 4. Demonstration

### Demo data

```bash
cd backend && php artisan db:seed --class=DemoSeeder
```

This creates four students: `nadia@`, `arif@`, `mim@` and `tahmid@uninest.test`. All use the password
`uninest-demo-2026`, a test value that is not for real accounts. It also creates community posts with
votes and threaded comments, three public exams (MCQ, mixed, CQ) with leaderboard results, and a few
notifications. It runs only once, and never in production. Shared PDFs are not included: upload two or
three yourself, as one of the demo students.

### Checklist (about 10 minutes)

- [ ] `curl -s http://localhost:8000/api/health` shows `"database":"ok"`. For the assistant, it should also
      show `"ai_service":"ok"`.
- [ ] Log in as **Nadia**. The bell shows unread notifications; open one and it jumps to the comment.
- [ ] **Home:** the dashboard shows Nadia's numbers and activity. Click **বাং**: the whole interface switches
      to Bangla, numbers included; switch back with **EN**. Toggle the theme.
- [ ] **Discuss:** upvote Tahmid's post, open Nadia's PERT post and reply to a comment.
- [ ] **Exam Studio:** open *Sorting algorithms speed quiz* and look at the leaderboard (🥇 Nadia
      10/10). Create a short mixed exam (2 MCQ + 1 CQ, 5 minutes, public).
- [ ] Log in as **Arif**. Take the new exam: the timer runs in the corner and answers autosave. Submit
      and look at the review (MCQ marked, CQ *awaiting marking*). Nadia now has a notification.
- [ ] **My uploads:** upload a lecture PDF as *Shared* with a course; it reaches **Ready**.
- [ ] **Library:** pick the course, open the material with **Read**. Use the thumbnails, the page box,
      zoom and **Find**. Select a sentence: the popover offers *Explain*. That needs the AI service and the
      model; see section 2 for the heat warning.
- [ ] Log in as **Mim**: Arif's shared PDF is in the Library, but a *Private* upload is not.

Verified on 2026-11-15 in a real browser, with the demo data. Without the AI service running, the
assistant shows *"The AI service is not reachable right now"*.

- Feed, votes, threaded comments, notifications with the jump to a comment;
- an exam taken with the timer, autosave, submit and review; the leaderboard;
- the Library, and the reader with PDF rendering and text selection feeding the assistant;
- light and dark themes, and the phone layout.

## 5. Known limitations

- **Thermals:** each real answer pushes the CPU to 90–95 °C. Leave ~1 minute between questions. If the
  laptop throttles, use the mock.
- **Citations:** the fine-tuned 1.5B model sometimes answers without `[S#]` markers. UniNest then
  withholds the answer ("could not give an answer that points to the materials") rather than showing
  unverifiable text, and shows the passages it found instead.
- Citations are checked as references to passages the model was shown, not as proof that the passage
  supports the sentence. The UI says so under every answer.
- **Waiting for the AI update:** AI-generated exams, AI marking of written (CQ) answers (they stay
  *awaiting marking*), whole-chapter notes and summaries, and follow-up (conversation) questions.
- No moderation tools yet for posts and comments (authors can edit/delete their own).
- No admin panel: courses and teachers come from `CatalogSeeder`, and removing someone's shared file
  requires server access.
- One question is answered at a time; others wait in line (at most 2 pending per student).
- Scanned PDFs (images only) have no OCR: such pages can't be searched.
- `AI_RAG_MIN_SCORE` is 0.30 by default; an experimental value, see `docs/rag-evaluation.md`.
- The development `.env` has `APP_DEBUG=true`, so error responses include stack traces. Set
  `APP_DEBUG=false` for anything other than local development.
- The model may repeat a document's own mistakes. It is instructed to point out contradictions inside
  a document instead of correcting them, but a 1.5B model does not always notice them.

For a server installation, see [`deployment.md`](deployment.md).

## 6. Tests

```bash
cd ai-service && uv run pytest -q          # AI service (fake models; no inference)
cd backend && php artisan test             # Laravel (AI service faked)
cd frontend && npm test && npm run build   # React (fake server) + production build
```
