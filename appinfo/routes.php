<?php

return [
	'routes' => [
		['name' => 'page#index', 'url' => '/', 'verb' => 'GET'],
		['name' => 'api#files', 'url' => '/files', 'verb' => 'GET'],
		['name' => 'api#exclude', 'url' => '/excluded', 'verb' => 'PUT'],
	],
];
