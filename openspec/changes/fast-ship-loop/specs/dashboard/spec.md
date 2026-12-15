## ADDED Requirements

### Requirement: The update offer covers an app-only update
A pod SHALL show "update available" when its image is behind the pin, or when its bundle is behind the
current bundle and its image meets the bundle's `requires_image_min`. The update dialog SHALL say which
kind of update runs. For an app-only update it SHALL say that the pod is not restarted and that the
agent restarts and resumes its conversation. The cockpit SHALL show both versions, as
`image <version> · app <version>`.

#### Scenario: Only the bundle is behind
- **WHEN** a pod's image is current and its bundle is behind
- **THEN** the cockpit offers an app update and names what it contains
