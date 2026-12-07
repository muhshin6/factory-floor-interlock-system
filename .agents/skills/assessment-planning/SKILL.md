---
name: assessment-planning
description: Plans this factory interlock assessment, checks prerequisites, and manages implementation milestones.
---

# Assessment Planning

Read docs/REQUIREMENTS.md, docs/ACCEPTANCE_TESTS.md and docs/PROGRESS.md. List source requirements vs explicit assumptions. Create a compact plan, API contract and minimal folder tree. Use the provided timebox. Do not start with UI. Scaffold only what is needed; check node -v and npm -v; use Node 24 and file-backed node:sqlite, short synchronous DB transactions. Do not install a global tool or replace existing files without consent. At each gate record changed files, actual test command/result and next action. Stop for unresolved safety failures; leave incomplete work clearly labeled. Use docs/README_TEMPLATE.md to prepare the final README. Do not add deployment/auth/MQTT unless the core is complete.
