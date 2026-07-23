# Repository Guidelines

## Project Structure & Module Organization

This repository is a Tauri 2 desktop application with a React/Vite frontend and a Rust backend. Frontend code lives in `src/`: reusable UI is under `components/`, stateful logic under `hooks/` and `contexts/`, API helpers under `lib/`, provider definitions under `config/`, and translations under `i18n/locales/`. Rust application code is in `src-tauri/src/`, organized into commands, services, database access, proxy handling, and provider-specific configuration. Frontend tests mirror these areas in `tests/`; Rust integration tests are in `src-tauri/tests/`. Documentation and images belong in `docs/` and `assets/`.

## Build, Test, and Development Commands

- `pnpm install`: install Node dependencies.
- `pnpm dev`: run the complete Tauri application with hot reload.
- `pnpm dev:renderer`: run only the Vite renderer on port 3000.
- `pnpm build`: create the production desktop bundle.
- `pnpm typecheck`: run strict TypeScript checks without emitting files.
- `pnpm test:unit`: run the Vitest suite once; use `pnpm test:unit:watch` while developing.
- `pnpm format:check`: verify Prettier formatting; `pnpm format` applies it.
- `cd src-tauri && cargo fmt --check && cargo clippy && cargo test`: validate the Rust backend.

## Coding Style & Naming Conventions

Use strict TypeScript, React function components, and the `@/` alias for imports from `src/`. Follow existing two-space frontend formatting and let Prettier decide line wrapping. Name components in PascalCase (`ProviderCard.tsx`), hooks with a `use` prefix, and utilities in camelCase. Rust files and modules use snake_case; Tauri command names exposed to the frontend must use camelCase. Keep provider-specific behavior in the existing config/service boundaries rather than adding conditionals to shared UI code.

## Testing Guidelines

Vitest uses jsdom, Testing Library, and MSW setup from `tests/setupTests.ts` and `tests/msw/`. Name frontend tests `*.test.ts` or `*.test.tsx` and place them in the matching test category. Add focused regression coverage for changed hooks, provider configuration, commands, or persistence behavior. Rust tests should use `src-tauri/tests/*.rs`. No fixed coverage threshold is enforced, but new behavior must be exercised.

## Commit & Pull Request Guidelines

Use Conventional Commits such as `feat(provider): add preset` or `fix(proxy): preserve headers`. Keep each PR limited to one issue, explain behavior and verification, link the related issue, and include screenshots for visible UI changes. Run the relevant TypeScript, Vitest, and Cargo checks before submission. User-facing text must use i18next and update all locale files. Report security issues through `SECURITY.md`, not public issues.
