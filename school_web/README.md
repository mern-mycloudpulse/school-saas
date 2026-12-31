# School Admin app

The website where a School Admin signs in and runs one school.

- `npm run dev` opens it at http://localhost:5173 and needs the API on port 4000 (`npm run dev` in `apps/api`).
- `npm run demo` opens the sample data at http://localhost:5176 and needs `npm run demo` in `apps/api`.

To add a module page, import it in `src/App.jsx` and list it in `PAGES`. The menu itself is in `src/lib/menu.js`.
