# Trigger evals

Check these whenever the `description` in SKILL.md changes.

Should trigger:

- "/prototype three layouts for the orders list": trigger; disposable UI variations before implementation.
- "show me clickable options for the refund threshold rule": trigger; a clickable logic/state model.
- "make a decisions page for the onboarding flow": trigger; a standalone decision page.

Should not trigger:

- "/council review orders-variations-r2.html": no trigger; reviews an existing artifact through council.
- "implement variant 3 in the app": no trigger; production implementation is a separate request.
- "publish a dashboard artifact of these metrics": no trigger; requests a hosted page and publication.
- "build the settings page in React": no trigger; requests a production build.
