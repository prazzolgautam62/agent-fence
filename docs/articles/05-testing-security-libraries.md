# Testing a security-critical TypeScript library

*Draft.*

An authorization library has an unusual failure mode: when it is wrong, nothing visibly
breaks. The call goes through, the page renders, and the bug shows up later in an
incident review. Tests have to look for things that did not fail.

Here is the test stack behind agent-fence, and what each layer catches.

## 1. Unit tests at 100% branch coverage

Coverage is a floor, not a goal, but in a library where every branch is a decision, an
untested branch is an unreviewed decision. CI fails under 100% statements and branches
for the core.

## 2. Security regression tests

A separate `tests/security/` folder holds one test per attack: cross-tenant reads, a
payload changed after approval, self-approval, replay, twenty concurrent executions of
one approval (exactly one runs), prototype pollution, getters that change value between
reads. Each is written to fail without the fix.

## 3. Property tests

`fast-check` generates hundreds of random inputs per run for invariants that must hold
for all of them. For example: for any JSON payloads A and B that differ, an approval granted for A
never runs B.

## 4. Mutation testing

Coverage says a line ran; it does not say a test would notice if the line were wrong.
Stryker changes the code (flips `===` to `!==`, removes a condition, empties a string)
and reruns the tests. A surviving mutant is a bug the suite would miss. The first run
here scored 90%; the survivors pointed at real gaps (an unhandled rejection from a
failing log handler, a missing boundary value) and a few equivalent mutants. It is too
slow for every pull request, so it runs before releases.

## 5. Type tests

`expectTypeOf` tests pin the public types: inference of tool arguments from the adapter options,
narrowing of result unions, `@ts-expect-error` on invalid policies. A type regression is
an API break even if the runtime is fine.

## 6. Package tests

Most "works on my machine" bugs live in packaging. CI packs the tarball, installs it in
a clean project, imports it from ESM and CommonJS, runs the examples against it, and
type-checks a consumer with TypeScript 5.5, 6.0, and 7.0 under `nodenext` and `bundler`
resolution. `publint` and `are-the-types-wrong` check the manifest.

## 7. Documentation tests

README code blocks marked as verified are extracted, type-checked, and run against the
packed package, and their `// "expected"` comments are compared with real output. Docs
that drift fail CI.

## 8. Integration and end-to-end tests

Adapters run against the real SDKs (both MCP SDK lines, two AI SDK majors) in process,
and the HR demo runs one end-to-end test per boundary over HTTP, through a scripted
model, so the whole path from request to tool is covered without network calls.

None of these is exotic. The point is that each layer catches a class of bug the
others cannot, and for a security library, the cheap layers are not optional.
