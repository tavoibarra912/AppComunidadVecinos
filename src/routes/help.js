import { Router } from "express";
import { helpArticles, helpCategories } from "../help-catalog.js";
import { createHelpReader } from "../help.js";
import { policyData } from "../security.js";

const unavailable = "Este artículo no está disponible.";
const optionalQuery = (value, limit) =>
  value === undefined || (typeof value === "string" && value.length <= limit);

export function createHelpRouter({ categories = helpCategories, articles = helpArticles } = {}) {
  const router = Router();
  const reader = createHelpReader(categories, articles);
  router.get("/", (req, res) => {
    const { q, category } = req.query;
    if (!optionalQuery(q, 200) || !optionalQuery(category, 100))
      return res.status(400).json({ error: "Revisa los filtros de búsqueda." });
    res.json(reader.list(req.user, policyData(), { q, category }));
  });
  router.get("/:id", (req, res) => {
    const article = reader.get(req.user, policyData(), req.params.id);
    if (!article) return res.status(404).json({ error: unavailable });
    res.json(article);
  });
  return router;
}

export default createHelpRouter();
