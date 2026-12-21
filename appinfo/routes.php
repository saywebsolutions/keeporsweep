<?php

return [
	'routes' => [
		['name' => 'page#index', 'url' => '/', 'verb' => 'GET'],
		['name' => 'page#tabs', 'url' => '/tabs', 'verb' => 'GET'],
		['name' => 'api#files', 'url' => '/files', 'verb' => 'GET'],
		['name' => 'api#exclude', 'url' => '/excluded', 'verb' => 'PUT'],
		['name' => 'api#folder', 'url' => '/folder', 'verb' => 'PUT'],
		['name' => 'api#docx', 'url' => '/docx/{id}', 'verb' => 'GET'],
		['name' => 'plant#saveKey', 'url' => '/plants/key', 'verb' => 'PUT'],
		['name' => 'plant#identify', 'url' => '/plants/{id}', 'verb' => 'POST'],
		['name' => 'tabs#links', 'url' => '/tabs/links', 'verb' => 'GET'],
		['name' => 'tabs#folders', 'url' => '/tabs/folders', 'verb' => 'PUT'],
		['name' => 'tabs#state', 'url' => '/tabs/state', 'verb' => 'PUT'],
	],
];
