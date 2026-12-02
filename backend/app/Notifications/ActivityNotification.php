<?php

namespace App\Notifications;

use Illuminate\Notifications\Notification;

/**
 * One in-app notification (stored in the `notifications` table, shown by the bell in the SPA).
 * `url` is a path inside the React app, e.g. "/posts/3#comment-7". `title` is the English text;
 * `params` (actor, subject, score…) let the SPA write the same message in another language.
 */
class ActivityNotification extends Notification
{
    public function __construct(
        public string $kind,   // post_comment | comment_reply | exam_attempt
        public string $title,
        public string $url,
        public array $params = [],
    ) {}

    /** @return list<string> */
    public function via(object $notifiable): array
    {
        return ['database'];
    }

    public function toArray(object $notifiable): array
    {
        return ['kind' => $this->kind, 'title' => $this->title, 'url' => $this->url, 'params' => $this->params];
    }
}
