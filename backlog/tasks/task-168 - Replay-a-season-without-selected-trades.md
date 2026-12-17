---
id: TASK-168
title: Replay a season without selected trades
status: Done
assignee:
  - '@codex'
created_date: '2026-12-17 14:24'
updated_date: '2026-12-17 14:25'
labels: []
dependencies: []
ordinal: 177000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Add a read-only trade replay under Other tools.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Select multiple trades and compare head-to-head records including opponents
- [x] #2 Optimize eligible starters by projection and score actual points
- [x] #3 Fill gaps with weekly free agents and support overrides
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 - Tests pass
- [x] #2 Docs updated
<!-- DOD:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Integrate trade replay with current main and validate the isolated branch.
<!-- SECTION:PLAN:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Integrated trade replay with the Other tools menu on main. Verified the production build, lint, formatting, 960 passing tests with one skip and two Playwright checks including accessibility. ESPN coverage uses fixtures.
<!-- SECTION:FINAL_SUMMARY:END -->
