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
cd ai-service && AI_LLM_URL=http://127.0.0.1:8091 uv run uvicorn app.main:app --port 8001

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

1. **Register** and log in.
2. **My materials:** upload a PDF (max 20 MB). Optionally choose a course, section, topic and material type.
   Choose **Shared**, which every student can find and ask about, or **Private**, which only you can see.
   The status goes *Waiting → Indexing → Ready*. Pages without text, such as scanned images, are listed
   because they can't be searched.
3. **Explore materials:** browse and filter the materials other students shared, by course, section,
   teacher, type or search text.
4. Tick the box on one or more **Ready** materials (yours or shared ones, up to 20). Then choose **Ask about it**.
5. **AI assistant:** type a question and choose **Ask**. The answer appears after "Waiting in line" and
   "Thinking", typically in 20–40 s with the real model. Every answer cites passages as `[S1]`, `[S2]`, …,
   with the file name and page. The passages found are listed under the answer.
6. If no passage states the answer, the assistant replies *"I don't know based on the provided
   documents."* and gives a short reason. Answers without valid citations are withheld the same way.
7. Only the uploader can re-index or delete a material. If a material is deleted or made private later,
   its passages disappear from other students' earlier answers.

## 4. Demonstration checklist (about 10 minutes)

Prepare two or three short academic PDFs with real text, for example lecture notes or a paper, and let
the CPU cool first.

- [ ] `curl -s http://localhost:8000/api/health` shows `"ai_service":"ok"`.
- [ ] Register **Student A**. Upload PDF 1 as *Shared* with a course and topic. Upload PDF 2 as *Private*.
      Both reach **Ready**.
- [ ] Student A: select PDF 1, open the assistant, and ask a question it answers. The answer shows `[S1]`
      citations; clicking one jumps to the cited passage and page.
- [ ] Ask an unrelated question, for example "What is the capital city of France?". The reply is the
      refusal sentence, with the hint that nothing was close enough. This refusal never calls the model.
- [ ] Log out. Register **Student B**. *My materials* is empty. *Explore* shows PDF 1 but not the
      private PDF 2.
- [ ] Student B: filter Explore by the course, select PDF 1, and ask a question. It is answered from A's
      shared material. There are no re-index or delete buttons on A's material.
- [ ] Student B: *Your questions* lists only B's questions.
- [ ] Optional: Student A deletes PDF 1. B's earlier answer now shows the source as no longer available.

Verified on 2026-11-14 with the real fine-tuned model:

- the PERT handout was answered with `[S2]` (page 3);
- the unrelated question was refused;
- private and shared access behaved as listed above.

## 5. Known limitations

- **Thermals:** each real answer pushes the CPU to 90–95 °C. Leave ~1 minute between questions. If the
  laptop throttles, use the mock.
- **Citations:** the fine-tuned 1.5B model sometimes answers without `[S#]` markers. UniNest then
  withholds the answer ("could not give an answer that points to the materials") rather than showing
  unverifiable text.
- Citations are checked as references to passages the model was shown, not as proof that the passage
  supports the sentence. The UI says so under every answer.
- One question is answered at a time; others wait in line (at most 2 pending per student).
- Scanned PDFs (images only) have no OCR: such pages can't be searched.
- `AI_RAG_MIN_SCORE` is 0.30 by default; an experimental value, see `docs/rag-evaluation.md`.
- The development `.env` has `APP_DEBUG=true`, so error responses include stack traces. Set
  `APP_DEBUG=false` for anything other than local development.
- The model may repeat a document's own mistakes. It is instructed to point out contradictions inside
  a document instead of correcting them, but a 1.5B model does not always notice them.

## 6. Tests

```bash
cd ai-service && uv run pytest -q          # AI service (fake models; no inference)
cd backend && php artisan test             # Laravel (AI service faked)
cd frontend && npm test && npm run build   # React (fake server) + production build
```
