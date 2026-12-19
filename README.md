# Bread Datetime Card

A touch-friendly 12h/24h analog clock-dial time and inline date picker card for Home Assistant `input_datetime` helpers.

## Open the picker from a dashboard action

Use any dashboard control that supports `fire-dom-event`. The card resource must be loaded, but you don't need an inline card on the dashboard.

Add this example in the dashboard YAML editor and replace `input_datetime.alarm` with your helper in both places.

```yaml
type: button
entity: input_datetime.alarm
name: Morning alarm
icon: mdi:alarm
show_state: true
tap_action:
  action: fire-dom-event
  bread_datetime:
    entity: input_datetime.alarm
```

To reuse an existing control, copy just the `tap_action` block. You can also use `hold_action` or `double_tap_action` on controls that support those gestures. The helper under `bread_datetime` determines what the picker edits.

The picker opens on the device you tapped. **Save** updates the helper once. **Cancel** or **Escape** discards your changes.

## Show the picker inline

For a picker that stays on the dashboard and applies changes immediately, use the card directly.

```yaml
type: custom:bread-datetime-card
entity: input_datetime.alarm
```

## Options

Set these under `bread_datetime` for a popup or alongside `entity` for an inline card.

| Option | Default | Behaviour |
| --- | --- | --- |
| `name` | Helper name | Override the picker title. |
| `icon` | Helper or default icon | Override the picker icon. |
| `time_format` | `auto` | Follow the user profile or choose `"12"` or `"24"`. |
| `minute_step` | `1` | Set the minute increment from 1 to 30. |
| `auto_advance` | `true` | Switch to minutes after choosing an hour on the dial. |
