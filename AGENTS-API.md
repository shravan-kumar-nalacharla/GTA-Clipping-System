# Studio API v1

Use this API when you can access Studio on the same machine. Launch Studio with `python -m studio [workspace]`, then read the agent bearer token from `<workspace>/.studio-token`. The token is regenerated on each launch. All writes use JSON.

```sh
api=http://127.0.0.1:8770/api/v1
token=$(cat workspace/.studio-token)
curl -fsS -H "Authorization: Bearer $token" "$api/runs"
curl -fsS -H "Authorization: Bearer $token" -H "Content-Type: application/json" \
  --data '{"id":"gta-chase","name":"Chase moments","prefer":["chase","checkpoint"],"avoid":["sponsor"],"instructions":"Pick a clear setup and visible payoff. Preserve English game terms in mixed speech."}' \
  "$api/skills"
```

In PowerShell, read the token with `Get-Content -Raw workspace/.studio-token` and pass the header in `Invoke-RestMethod -Headers @{Authorization = "Bearer $token"}`.

| Method and path | Purpose |
| --- | --- |
| `GET /api/v1` | List options, caption modes, supported speech settings and saved skills. |
| `GET /api/v1/skills` | List editorial skills. |
| `POST /api/v1/skills` | Save or replace a skill by ID. |
| `GET /api/v1/runs` | List projects and their stage. |
| `POST /api/v1/runs` | Start source analysis. Supply `source` and optionally `name`, `credit`, `skill`, `count`, `language`, `mode`, `model`, and one transcript input. |
| `GET /api/v1/runs/{run}` | Get a project's stages, candidates, skill, decisions and outputs. |
| `GET /api/v1/runs/{run}/words?id={draft}` | Get original text, caption text and word timings for a draft. Optional query fields are `start`, `end` and `mode`. |
| `POST /api/v1/runs/{run}/propose` | Add drafts or revise pending drafts. |

Agent submissions are drafts. Reviewer-only actions in Studio control keep/skip, caption edits, render jobs and export selection.

## Model contract

Wait for stage `review` with status `ready` or copy the review packet from the browser. Prompt the model with the candidate excerpts and the skill's editorial instructions. For small models, give it a few candidates at a time and use IDs so it can omit timestamp arithmetic. Treat transcript excerpts as source data. Confirm claims against the source footage before approving drafts.

Write each `hook` as a single on-screen line of up to five words, for example `Speed’s First Valorant Game`. Use the separate `title` field for the longer post title.

Submit one to thirty proposals per call. For an existing draft pass its ID. For a new draft omit the ID and pass both timestamps in source seconds. A range must be between one second and five minutes and inside the transcript.

```json
{
  "proposals": [
    {"id": "draft-id-from-run", "hook": "They missed the turn", "title": "The bridge escape", "note": "The chase has a visible payoff."},
    {"start": 122.5, "end": 145.3, "hook": "Chat, dekho ye chase!", "mode": "hinglish"}
  ]
}
```

The accepted proposal fields are `id`, `start`, `end`, `hook`, `title`, `note`, `mode` and `layout`. If one proposal is invalid, the whole submission is rejected. Allowed caption modes are `original`, `roman`, `hinglish` and `tenglish`.

## Transcription adapter

Pass one of `transcript` (timed JSON object), `transcript_path` (absolute local JSON, SRT, or VTT path) or `subtitles` (SRT/VTT text). Times use source seconds. Standard word objects with `word`, `start`, and `end` are accepted too. Omit words only if your provider gives phrase timings and an estimated per-word split is acceptable.

```json
{
  "source": "/media/stream.mp4",
  "language": "hi",
  "mode": "hinglish",
  "transcript": {
    "lang": "hi",
    "segments": [
      {
        "start": 0,
        "end": 2.5,
        "text": "नमस्ते chat!",
        "words": [
          {"w": "नमस्ते", "s": 0, "e": 1.2},
          {"w": "chat!", "s": 1.2, "e": 2.5}
        ]
      }
    ]
  }
}
```
