# Folder structure
The ZIP contains instructions only. Antigravity creates the application files below during implementation; names are suggested, not mandatory.

Factory_Interlock_Starter_Kit/
  .agents/skills/
    assessment-planning/SKILL.md
    domain-safety/SKILL.md
    sqlite-concurrency/SKILL.md
    rest-controller/SKILL.md
    operator-dashboard/SKILL.md
    test-and-submit/SKILL.md
  docs/
    REQUIREMENTS.md
    ACCEPTANCE_TESTS.md
    README_TEMPLATE.md
    PROGRESS.md
    FOLDER_STRUCTURE.md
    API.md                  # generated
  MASTER_PROMPT.md
  START_HERE.md
  .gitignore
  package.json              # generated root scripts
  server/                   # generated
    src/
      domain/               # state machine, scheduler
      services/             # serialized junction processing
      persistence/          # SQLite schema/repository
      controller/           # simulated PLC adapter
      routes/               # Express APIs
      app.js
      index.js
    tests/
    data/                   # local DB, ignored by Git
    package.json
  client/                   # generated React/Vite app
    src/
      components/
      hooks/
      api/
      App.jsx
    package.json
  README.md                 # generated final submission

Do not create unnecessary empty source folders manually. Open the extracted root (not its parent or client). Keep instructions in .agents/skills/; one SKILL.md per folder. Official documentation: https://antigravity.google/docs/skills
