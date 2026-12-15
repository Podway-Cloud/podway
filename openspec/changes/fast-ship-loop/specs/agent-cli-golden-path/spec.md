## ADDED Requirements

### Requirement: The gate runs on every image, whatever layer changed
The boot + sign-in golden-path gate SHALL run on every built image, including an image built from a
cached OS layer and the first image built on a new OS layer. `pod-base` SHALL move only after it passes.

#### Scenario: An app-layer-only build
- **WHEN** an image is built from a cached OS layer
- **THEN** the golden-path gate still boots it and runs the real sign-in before `pod-base` moves

### Requirement: CLI pins ship through a gated bundle
Because the agent CLIs ride the app bundle, a CLI version SHALL reach pods only in a bundle that passed the
golden-path gate. The CLI-drift canary SHALL stage a gated bundle, not an image.

#### Scenario: The weekly canary is green
- **WHEN** the canary's bundle with the latest CLIs passes the golden path
- **THEN** a gated bundle is staged for the owner, and no image build is needed
