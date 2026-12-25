# Using Vacation Light

## Floor plan

"Edit floor plan" above the plan opens the editor, "Done editing" closes it. There
you move rooms, change their size, put windows, doors and the
entrance on their walls and move the lamps inside them. With the keyboard the
arrows move a room, with Shift they resize it; a window or door moves along its
wall and Delete removes it. Moving the entrance to another hall, or anywhere in a
home without one, lets every way lead through that room: a new routine is drawn
then, and real evenings have to be selected again. "Start over" in "Set up rooms
and lamps" discards the floor plan and the settings once you apply it. A vacation
that is running goes on.

## During the vacation

- Automations that switch the same lamps keep running and get in the way. Turn
  them off for that time.
- Only the lamps of the plan are touched. Those that are on when the vacation
  begins with its first command, but should not be, go off. So does a lamp that
  comes on by itself because it got its power back.
- A lamp that cannot be reached is caught up on as soon as it is back, also when
  it still has to go off after the vacation. A light group counts as reachable
  as long as one of its lamps is, so a missing member is not caught up on.
  Choose the lamps themselves instead of the group.
- After the vacation only lamps that the plan turned on get an off command.
- When Home Assistant restarts during the vacation, lamps of the plan that are on
  but should not be go off, also those that somebody turned on by hand.
- Disabling the integration turns the lamps off and keeps the plan. Removing it
  turns them off and deletes everything. Both ask every lamp only once: one that
  does not answer at that moment stays as it is.
- If two people change rooms or settings at the same time, the first one saved
  stays. Home Assistant refuses a change that is not based on what it has, also
  one that waited for the connection. The card then shows what is stored and asks
  to make the change again if it is missing.
- If Home Assistant cannot write the plan, for example because the disk is full,
  only its log says so.
- `binary_sensor` "Vacation" is on while a plan is there, so already before the
  first evening. `button` "End vacation" turns off what the plan has on and
  deletes it. For example, when somebody comes home early (the entity ids depend
  on the language of your Home Assistant). If you start the vacation days ahead,
  turn this automation on when you leave, or it ends the vacation the next time
  you come home:

  ```yaml
  triggers:
    - trigger: state
      entity_id: person.me
      to: home
  conditions:
    - condition: state
      entity_id: binary_sensor.vacation_light_vacation
      state: "on"
  actions:
    - action: button.press
      target:
        entity_id: button.vacation_light_end_vacation
  ```

- The number of nights is fixed at the start, 60 at most. To extend it, start
  again.
