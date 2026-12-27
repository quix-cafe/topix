# Working with tanq

topix is managed by **tanq**, the control plane on this machine (http://localhost:4100). It starts and stops this project, shows its logs and git state, and runs coding agents in it. You don't need tanq to work here, but a few files let it show the project properly.

## `tanq.yaml` (in the project root, optional)

tanq rereads it whenever it changes, so add to it in the same change as the feature it describes. It can declare:

- `panel:` widgets for the project's page in tanq: stats from the app's API or database, buttons for scripts, tables, a log tail, a checklist. Mark a stat `launchpad: true` to show it on the project's tile. Full format: /home/kai/Code/tanq/docs/panels.md
- `timings:` background jobs or polls the app runs, so they appear (read-only) on tanq's Timing Map. Each has `label`, an interval (`every_s`, `every_min` or `interval_ms`), and optionally `id`, `kind`, `cost` and `hint`.

```yaml
panel:
  - type: stats
    items:
      - { label: Queue, http: GET /api/queue, pick: length }
timings:
  - { label: Nightly sync, every_min: 1440 }
```

Only commands written in `tanq.yaml` run from its buttons; keep them small and safe to repeat.

## `IDEAS.md` (project root)

A markdown checklist of ideas and to-dos. tanq shows it in its Ideas tab (web and phone). Keep one item per bullet, `- [ ] text`, and tick it (`- [x]`) when the work is done. Indented lines under a bullet are that item's details.

## Running the app

tanq finds a running app by the port it listens on and the folder it runs in, so start the app from this folder and keep its port stable. If it ships its own systemd user unit, tanq controls that unit.

## Rules of thumb

- Don't commit or push unless asked.
- Don't kill processes or free ports you didn't start; ask first.
- Mention anything you changed in `tanq.yaml` in your summary.
