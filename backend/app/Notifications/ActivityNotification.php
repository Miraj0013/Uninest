<?php

namespace App\Notifications;

use Illuminate\Notifications\Notification;

/**
 * One in-app notification (stored in the `notifications` table, shown by the bell in the SPA).
 * `url` is a path inside the React app, e.g. "/posts/3#comment-7".
 */
class ActivityNotification extends Notification
{
    public function __construct(
        public string $kind,   // post_comment | comment_reply | exam_attempt
        public string $title,
        public string $url,
    ) {}

    /** @return list<string> */
    public function via(object $notifiable): array
    {
        return ['database'];
    }

    /** @return array<string, string> */
    public function toArray(object $notifiable): array
    {
        return ['kind' => $this->kind, 'title' => $this->title, 'url' => $this->url];
    }
}
