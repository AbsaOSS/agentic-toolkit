# Python Quality Gates Report: {{REPO}}

> **Workflow recommendation (outside the quality-gates assessment):**
> Outside the Python quality gates assessment, we strongly recommend automating quality gates with **Make**. This is an optional workflow recommendation, not a quality gate, and does not affect gate statuses or the verdict.

## 1. Project information

| Field | Value |
|---|---|
{{PROJECT_ROWS}}

## 2. Local quality gates

Tools declared as dependencies or configured in the repository (pyproject.toml, requirements files, setup.cfg, tox.ini, pre-commit, Makefile).

| Gate | Requirement | Status | Tools | Evidence |
|---|---|---|---|---|
{{LOCAL_ROWS}}

## 3. CI enforcement

Gates executed by GitHub Actions workflows triggered on `pull_request` or `push`.

| Gate | Requirement | Status | Tools | Workflow | Evidence |
|---|---|---|---|---|---|
{{CI_ROWS}}

## 4. Summary

**Verdict:** {{VERDICT}}

| Gate | Requirement | Tool (CI) |
|---|---|---|
{{SUMMARY_ROWS}}

### {{RECOMMENDATIONS_HEADING}}

{{RECOMMENDATIONS}}
{{NOTES_SECTION}}
{{TARGET_NOTE}}