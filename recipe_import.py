"""Tandoor-compatible recipe URL extraction for Basket."""
import json
import sys

from recipe_scrapers import scrape_me

url = sys.argv[1]
recipe = scrape_me(url)
ingredients = [str(line).strip() for line in recipe.ingredients() if str(line).strip()]
print(json.dumps({"title": recipe.title(), "ingredients": ingredients}))
