## ADDED Requirements

### Requirement: A provider can apply an app bundle in place, or refuse it
A provider SHALL offer `applyBundle(id, bundle)`. The Incus provider SHALL apply it in place as the
app-bundle capability says. A provider that cannot SHALL return an unsupported result, and SHALL NOT
fall back to an image update by itself.

#### Scenario: Incus applies a bundle
- **WHEN** the control plane calls `applyBundle` on an Incus pod
- **THEN** the pod is not recreated and its volume stays attached

#### Scenario: The local provider is asked
- **WHEN** the control plane calls `applyBundle` on a self-host pod
- **THEN** the provider returns unsupported

### Requirement: Image builds start from a cached OS layer
The image build SHALL start from a local `pod-base-os-<key>` image when one exists for the current OS
inputs, and SHALL build that OS image first when it does not. It SHALL run an OS upgrade in the app
layer when the OS image is older than 7 days.

#### Scenario: Only pod-agent changed
- **WHEN** an image is built and the OS inputs did not change
- **THEN** the build launches from the cached OS image and does not reinstall OS packages
