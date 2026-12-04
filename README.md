# GTA Clipping Studio

A local video editor for turning videos and VODs into captioned 9:16 clips. Follow the project from source and transcript through the candidate timeline, draft review, rendering, quality checks and export.

## Copy-paste prompt for coding agents

Copy this block into OpenCode or your preferred coding agent. Fill in your video and clip count. Leave optional fields blank to use the defaults.

```text
Use GTA Clipping System to turn my source video into finished short clips.

Repository link: [https://github.com/shravan-kumar-nalacharla/GTA-Clipping-System]
YouTube video link or local video path: [PASTE HERE]
How many clips do you want?: [10]
Source language: [Auto-detect / English / Hindi / Telugu / mixed / other]
Caption style: [Original script / Romanized / Hinglish / Tenglish]
Moments to look for: [Optional. Example: funny reactions or intense gameplay]
Moments to skip: [Optional. Example: sponsor reads or loading screens]
Clip length: [Optional. Example: 15–35 seconds]
Output folder: [Optional. Default: use the repository’s standard output folder]

Clone or open the repository. Read its README and SKILL.md and follow its clipping workflow. If using Studio, follow AGENTS-API.md and use Studio’s review workflow to keep or skip drafts. Generate the clips and report the output paths.

Pick distinct moments that make sense on their own and have a clear payoff. Aim for the requested count. If the source has fewer strong moments, report how many you found.

Render vertical 9:16 clips. Keep each opening heading small, on one line, and around 4–5 words. On facecam-and-gameplay clips, place it at the divider with room for subtitles below. Keep captions faithful to the speaker, including mixed-language phrases and English game terms.

Keep the exports local for review. Include the source timestamps, a short title for each clip, and the paths to the rendered files.
```

## Get started

Install Python 3.12 and FFmpeg with `ffprobe` and libass. Run these commands from the repository.

**Windows PowerShell**

```powershell
winget install Gyan.FFmpeg
# Open a new terminal after installation.
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-studio.txt
.\.venv\Scripts\python.exe -m studio
```

**macOS or Linux**

```sh
# macOS: brew install ffmpeg
# Debian/Ubuntu: sudo apt install ffmpeg
python3.12 -m venv .venv
.venv/bin/python -m pip install -r requirements-studio.txt
.venv/bin/python -m studio
```

Studio opens at [127.0.0.1:8770](http://127.0.0.1:8770). Pass a folder to use a different workspace, for example `python -m studio "/path/to/my clips"`. On Windows, after setup you can also double-click `Open Studio.cmd`. Studio runs on one computer and binds to loopback. Each installation can process its own projects independently.

## Review workflow

1. **Source and transcript.** Paste a supported video/VOD URL or use an absolute path to a local video. Choose Auto for mixed speech, or select a spoken language. Import timed text to reuse a Clipper transcript or use an external transcription provider.
2. **Candidates.** Studio ranks passages using available stream signals, transcript patterns and optional skill terms. The timeline shows where each draft belongs. You can also add a range manually.
3. **Review.** Preview the source, adjust the range, hook or framing, and correct captions word by word. Keep or skip each draft. Skipped and pending drafts stay outside the render.
4. **Edit and render.** Scrub a vertical preview, set your in/out points, and tune opening titles, title motion, captions and framing. Choose a clip look or one of 13 whole-video designs, including YouTube Shorts Banner, light and dark social posts, podcast, broadcast and tech. Whole-video designs take a profile avatar, name, handle, statement, verification badge, font, corner radius and subtitle placement. Save looks for reuse. Render kept drafts and review the quality report.
5. **Release.** Approve finished clips. Schedule them in Publishing or download a ZIP with the video, cover, post text and timed SRT where available.

Projects, choices and outputs live in `<workspace>/studio-runs/`. Existing Clipper projects can use their `clips/src/*.json` files as transcript inputs. Source paths must remain accessible for preview and render. Studio handles media jobs one at a time on each installation.

In the editor, **Framing** has editable Solo, Centered, Duo and Trio source regions, timeline zoom and optional 16:9 output. Manual drafts can run up to five minutes, with shorter limits for some publishing destinations. **Heading** has multiline text, selected-text formatting, an emoji picker, and font and banner controls. **Captions** accepts a clip-relative SRT file. Editing an SRT import uses the selected in-point as its time origin.

## Publish with Zernio

1. Connect your YouTube, Instagram or TikTok account in [Zernio](https://my.zernio.com/). Create an API key there.
2. Open the **Publishing** tab and enter the API key, or set `ZERNIO_API_KEY` for the Studio process. Keys entered in the UI are saved in a local workspace dotfile and are separate from the agent token.
3. In **Outputs**, choose **Approve for release**. From **Publishing**, select approved clips and destinations, choose a starting date and spacing, then schedule.
4. Check **Deliveries** for scheduled times, errors and published links. Pause local uploads or cancel a pending delivery. Pausing keeps existing Zernio schedules intact. A cancellation can race with a post that is already going live.

Studio keeps local deliveries across restarts. Keep Studio running to send jobs still in the local queue. Studio uploads within two days of the scheduled time because [Zernio temporary uploads expire after seven days](https://docs.zernio.com/guides/media-uploads). Zernio handles publication after it accepts a schedule. Missed slots go to **Needs attention**. The queue works across projects and checks for duplicate clip/channel deliveries. TikTok requires an individual clip preview and confirmation for each creator.

## Indian languages and mixed speech

- **Original / mixed script** preserves the transcript text as supplied and uses bundled Noto fallback fonts for major Indic scripts.
- **Roman / Latin script** transliterates native-script words while keeping existing English text. **Hinglish** and **Tenglish** add Hindi and Telugu language hints. Transliteration keeps the spoken wording and timing. Correct names, game terms and preferred spellings in the timed caption editor.
- Local Faster Whisper provides English and its supported Indian languages. Auto enables per-segment language detection. Accuracy varies by audio, model, accent and within-sentence code-switching.
- Use **JSON, SRT or VTT import** for any language, including the eight scheduled languages shown as import-only in Studio. This makes all 22 scheduled Indian languages usable in the clipping workflow. An external ASR model must produce timed text for languages outside the built-in transcription options. Subtitle/segment-only timing is interpolated for individual words.

External model examples include [AI4Bharat IndicConformer](https://huggingface.co/ai4bharat/indic-conformer-600m-multilingual) for the scheduled languages. Romanization uses [uroman](https://github.com/isi-nlp/uroman). [Faster Whisper](https://github.com/SYSTRAN/faster-whisper) downloads its selected local model on first use.

## AI agents and skills

The default workflow runs without an editorial AI model. Models that can only return text can use the review prompt and return JSON. Agents with local HTTP access can read projects and submit proposals directly. The same packet works with local, open-source and cloud models. The browser reviewer makes render and export decisions.

In **Skills**, save editorial instructions and the terms to prioritize or downrank. The built-in picker uses terms directly. Agents also receive the instructions as part of the review packet. Export a skill as JSON or a reusable `SKILL.md`.

See [Agent API](AGENTS-API.md) for commands and transcript examples.

## Credits

Built on [NoCodeHack GTA6 Clipper v1.0.16](https://gitlab.com/nocodehack.io/gta6-clipper/-/commit/b2359df18081dc75e2ea493b37d9f6d73ceebe4a). The editing desk takes inspiration from the [NeonClipping preview and text editor](https://github.com/iamajmeena/neonclipping). The legacy Clipper remains available through `python app.py <workspace>`. See the [MIT license](LICENSE) and [third-party notices](NOTICE.md). Use source footage you have permission to reuse and retain creator credit.
