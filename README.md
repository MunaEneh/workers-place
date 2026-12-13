# Workers Place

A team collaboration tool that shows where everyone is at, without hovering. Each teammate is a character setting up their own corner of a snowy Christmas village, and every task they finish builds it up.

Built for Netlify Unwrapped (week 2, work tools).

- **Netlify Database** saves each team's village (people, tasks, coins, cheers, notes, islands), so everyone who opens the team link sees the same place. See `netlify/functions/place.mts` and `netlify/database/migrations`.
- **Netlify AI Gateway** lets the village guides answer questions about the team's progress. See `netlify/functions/guide.mts`.
- No sign-in: opening the site gives you a copy of a sample team that is already at work, with a link you can share.

Christmas Village models by Polyfork (polyfork.dev), used under the Polyfork licence. Only the built page is included here, not the model kit files.
