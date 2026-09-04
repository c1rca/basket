"""Tandoor-compatible recipe extraction with a deny-by-default network policy."""
import ipaddress
import json
import socket
import sys
from urllib.error import HTTPError
from urllib.parse import urljoin, urlsplit
from urllib.request import Request, build_opener, HTTPRedirectHandler


def is_public_address(address):
    """Return true only for globally-routable unicast IP addresses."""
    return address.is_global


def resolve_public_url(raw_url):
    """Validate a HTTP(S) URL and reject hosts with any non-public DNS answer."""
    url = urlsplit(raw_url)
    if url.scheme not in ('http', 'https') or not url.hostname or url.username or url.password or url.port:
        raise ValueError('Recipe URL must be a complete public http(s) URL.')
    try:
        answers = socket.getaddrinfo(url.hostname, url.port or (443 if url.scheme == 'https' else 80), type=socket.SOCK_STREAM)
    except socket.gaierror as error:
        raise ValueError('Recipe URL host could not be resolved.') from error
    addresses = {item[4][0] for item in answers}
    if not addresses or any(not is_public_address(ipaddress.ip_address(address)) for address in addresses):
        raise ValueError('Recipe URL must resolve only to public addresses.')
    return raw_url


class NoRedirect(HTTPRedirectHandler):
    """Return redirect responses so every target can be checked before a fetch."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def fetch_public_html(raw_url, opener=None):
    """Fetch a bounded recipe document, validating every redirect destination."""
    opener = opener or build_opener(NoRedirect())
    url = raw_url
    for _ in range(5):
        resolve_public_url(url)
        request = Request(url, headers={'User-Agent': 'Basket recipe importer'})
        try:
            response = opener.open(request, timeout=10)
        except HTTPError as error:
            response = error
        if response.code in (301, 302, 303, 307, 308):
            location = response.headers.get('Location')
            if not location:
                raise ValueError('Recipe URL redirected without a destination.')
            url = urljoin(url, location)
            continue
        if response.code < 200 or response.code >= 300:
            raise ValueError('Recipe page could not be fetched.')
        content = response.read(1_000_001)
        if len(content) > 1_000_000:
            raise ValueError('Recipe page is too large.')
        return content.decode('utf-8'), url
    raise ValueError('Recipe URL redirected too many times.')


def main(raw_url):
    html, url = fetch_public_html(raw_url)
    from recipe_scrapers import scrape_html
    recipe = scrape_html(html, org_url=url)
    ingredients = [str(line).strip() for line in recipe.ingredients() if str(line).strip()]
    return {"title": recipe.title(), "ingredients": ingredients}


if __name__ == '__main__':
    try:
        print(json.dumps(main(sys.argv[1])))
    except (IndexError, ValueError) as error:
        print(json.dumps({"error": str(error)}), file=sys.stderr)
        raise SystemExit(2)
