"""FounderOS's own brief for a Claude Code session (spec/modules/M02-studio.md 6.17).

Built from the ClaimPayload: the kind, the edit, the local footage folders, the
ask, the notes (`general` or `at m:ss`), the pinned shots ("Use shot {id}
({file} {in}-{out}) at {at}"), the style and the compiled rules Go sends in
`brief`. The working rules (run every pipeline command through the live
wrapper, mark notes and register the version through the loopback worker
API) are never cut. At most 12,000 characters: the compiled rules are cut
first, then the notes, then the shots.
"""

from __future__ import annotations

import json
from typing import Any

CAP = 12_000
EDIT_KINDS = ("start_edit", "revise", "rerender", "smoke")


def clock(ms: int | None, tenths: bool = False) -> str:
    if ms is None:
        return "anywhere"
    s = max(0, int(ms)) / 1000
    m, sec = int(s // 60), s % 60
    if tenths:
        return f"{m}:{sec:04.1f}"
    return f"{m}:{int(sec):02d}"


def note_line(n: dict) -> str:
    where = "general" if n.get("at_ms") is None else f"at {clock(n['at_ms'])}"
    return f"- note {n['id']} {where}: {str(n.get('body') or '').strip()}"


def shot_line(s: dict, files: dict[str, str]) -> str:
    f = files.get(str(s.get("clip_id")), "clip " + str(s.get("clip_id")))
    return (f"- Use shot {s['shot_id']} ({f} {clock(s.get('t_in_ms'), True)}-{clock(s.get('t_out_ms'), True)}) "
            f"at {clock(s.get('at_ms'))}")


def _curl(shim_url: str, token: str, method: str, route: str, body: dict) -> str:
    return (f"curl {shim_url}/api/webhooks/glassjaw/{route} -sS -X {method} -H 'authorization: Bearer {token}' "
            f"-H 'content-type: application/json' -d '{json.dumps(body)}'")


def build(job: dict, *, shim_url: str, token: str, library_root: str, can_grade: bool, cap: int = CAP) -> str:
    kind = job.get("kind") or "start_edit"
    ref = job.get("ref")
    edit_id = job.get("edit_id") or "(none)"
    files = {str(i.get("clip_id")): str(i.get("filename") or "") for i in job.get("inputs") or []}
    shoots = sorted({str(i.get("shoot_id") or "unsorted") for i in job.get("inputs") or []})

    head = [f"You are a FounderOS Studio editing machine, running job {ref} ({kind}) for FounderOS.", ""]
    head.append(f"Edit: {job.get('edit_name') or '(new)'} (edit id {edit_id})")
    if job.get("format"):
        head.append(f"Format: {job['format']}")
    if job.get("owner"):
        head.append(f"Owner: {job['owner']}")
    graded = job.get("graded")
    head.append(f"Graded footage: {'yes' if graded else 'no' if graded is False else 'unknown'}"
                + (" (skip the grade)" if job.get("skip_grade") else ""))
    if shoots:
        head.append("Footage folders (under the library root): " + ", ".join(f"02 Raw Footage/{s}/" for s in shoots))
    head.append(f"Library root (GLADOS_MEDIA_ROOT): {library_root}")
    st = job.get("style")
    if st:
        head.append(f"Style: {st.get('name')}" + (f". {st['notes']}" if st.get("notes") else ""))
    skills = job.get("skills") or []
    if skills:
        head.append("Skills: " + ", ".join(f"{s['slug']} ({s.get('version')})" for s in skills))
    idea = job.get("idea")
    if idea:
        head.append(f"Idea: {idea.get('title')}. Hook: {idea.get('hook')}. Body: {idea.get('body')}. CTA: {idea.get('cta')}")
    head.append(f"What was asked: {(job.get('ask') or '').strip() or '-'}")

    notes = [note_line(n) for n in job.get("notes") or []]
    shots = [shot_line(s, files) for s in job.get("shots") or []]
    rules = (job.get("brief") or "").strip()

    how = ["", "How to work:",
           "- Run every pipeline command through the live wrapper, so FounderOS shows real progress:",
           f"    uv run python -m glassjaw.live run --request {ref} --edit {edit_id} --kind {kind} -- <glassjaw args>",
           "- Follow the pinned skills and the rules above. Do not edit motion/, glassjaw/split.py or glassjaw/trials.py.",
           "- Footage, projects and finals stay inside the library root. The rclone remote fos: is that folder."]
    if notes:
        how += ["- Mark each note when you start it, and again when it is fixed (or cant_do with a one-line reason):",
                "    " + _curl(shim_url, token, "PATCH", "notes/<note id>", {"status": "fixing"}),
                "    " + _curl(shim_url, token, "PATCH", "notes/<note id>", {"status": "cant_do", "reason": "<one line>"})]
    if kind in EDIT_KINDS:
        how += ["- When the new version is rendered, register it, then stop (paths are relative to the library root):",
                "    " + _curl(shim_url, token, "POST", "versions", {"editId": edit_id, "number": "<n>",
                                                                       "videoPath": "04 Finals/<file>.mp4",
                                                                       "posterPath": "04 Finals/<file>.jpg", "durationS": "<seconds>"})]
    how += grade_section(job, kind, ref, can_grade)
    how.append("- If you cannot do it, say why in one line as the last line of your answer.")

    sections = {"rules": rules, "notes": "\n".join(notes), "shots": "\n".join(shots)}

    def render() -> str:
        out = list(head)
        if sections["notes"]:
            out += ["", "Notes on the latest version:", sections["notes"]]
        if sections["shots"]:
            out += ["", "Shots to use:", sections["shots"]]
        if sections["rules"]:
            out += ["", "Rules from FounderOS:", sections["rules"]]
        return "\n".join(out + how).strip() + "\n"

    text = render()
    for key in ("rules", "notes", "shots"):
        over = len(text) - cap
        if over <= 0:
            break
        body = sections[key]
        keep = max(0, len(body) - over - len(" (cut to fit)"))
        sections[key] = (body[:keep].rstrip() + " (cut to fit)") if keep else ""
        text = render()
    return text[:cap]


def grade_section(job: dict, kind: str, ref: Any, can_grade: bool) -> list[str]:
    if kind == "grade":
        return ["- This is only the colour grade for a cloud worker's job (" + str(job.get("ask") or "") + "). Grade, then hand it back:",
                "    uv run python -m glassjaw.live handoff-pull --job <job id>",
                f"    uv run python -m glassjaw.live run --request {ref} --edit {job.get('edit_id') or '-'} --kind grade -- uv run python -m glassjaw.cli grade <job id>",
                "    uv run python -m glassjaw.live handoff-push --job <job id>",
                "  then stop. FounderOS sends the graded clips back when this job finishes."]
    if kind not in EDIT_KINDS:
        return []
    if job.get("graded") or job.get("skip_grade"):
        return ["- The footage needs no grade here: run the pipeline without Resolve (--no-resolve)."]
    if can_grade:
        return ["- This machine grades in DaVinci Resolve itself."]
    return ["- This machine cannot colour grade. Hand the grade to a Mac:",
            f"    run the edit only to the preview (--until preview), then: uv run python -m glassjaw.live handoff-grade --request {ref} --job <job id>",
            "    (it waits until a Mac has graded, then pulls the graded clips), then render the final through the live wrapper."]
