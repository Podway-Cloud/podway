## ADDED Requirements

### Requirement: A recorded image names its OS layer and its app bundle
A recorded image SHALL name the `pod-base-os` layer it was built from (by its input key) and the app
bundle version it carries.

#### Scenario: An app-only image build
- **WHEN** an image is built from an existing OS layer
- **THEN** its record names that OS layer's key and the bundle version inside it
