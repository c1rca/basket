import ipaddress
import unittest
from unittest.mock import patch

from recipe_import import fetch_public_html, is_public_address, resolve_public_url


class RecipeNetworkPolicyTests(unittest.TestCase):
    def test_rejects_loopback_private_link_local_and_unspecified_addresses(self):
        for value in ('127.0.0.1', '10.0.0.1', '169.254.1.2', '192.168.1.2', '::1', 'fc00::1', '0.0.0.0'):
            with self.subTest(value=value):
                self.assertFalse(is_public_address(ipaddress.ip_address(value)))

    def test_accepts_globally_routable_addresses(self):
        self.assertTrue(is_public_address(ipaddress.ip_address('93.184.216.34')))
        self.assertTrue(is_public_address(ipaddress.ip_address('2606:2800:220:1:248:1893:25c8:1946')))

    @patch('recipe_import.socket.getaddrinfo')
    def test_resolution_rejects_a_host_when_any_answer_is_private(self, getaddrinfo):
        getaddrinfo.return_value = [
            (2, 1, 6, '', ('93.184.216.34', 0)),
            (2, 1, 6, '', ('127.0.0.1', 0)),
        ]
        with self.assertRaisesRegex(ValueError, 'public'):
            resolve_public_url('https://example.test/recipe')

    @patch('recipe_import.socket.getaddrinfo')
    def test_resolution_returns_normalized_public_url(self, getaddrinfo):
        getaddrinfo.return_value = [(2, 1, 6, '', ('93.184.216.34', 0))]
        self.assertEqual(resolve_public_url('https://example.test/recipe'), 'https://example.test/recipe')

    @patch('recipe_import.resolve_public_url')
    def test_every_redirect_target_is_checked_before_fetching(self, resolve):
        class Response:
            code = 302
            headers = {'Location': 'http://127.0.0.1/private'}

        class Opener:
            def open(self, request, timeout):
                return Response()

        resolve.side_effect = [None, ValueError('Recipe URL must resolve only to public addresses.')]
        with self.assertRaisesRegex(ValueError, 'public'):
            fetch_public_html('https://example.test/recipe', opener=Opener())
        self.assertEqual(resolve.call_args_list[1].args[0], 'http://127.0.0.1/private')


if __name__ == '__main__':
    unittest.main()
